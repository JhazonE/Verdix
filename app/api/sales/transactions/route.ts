import { NextRequest, NextResponse } from 'next/server';
// Force rebuild: Fixed import path
import { query, withTransaction, getNextReference, getNextReceiptNumber } from '@/lib/mysql';
import { lineCostExpr, unitCostExpr } from '@/lib/cost-of-sale';
import { profitOf } from '@/lib/profit';
import { deductFromBatches, getBatchCostingSettings } from '@/lib/batch-deduction';
import { isService } from '@/lib/product-type';
import { assertNoPackages } from '@/lib/package-components-db';
import { PACKAGE_SALES_REFUSAL, isPackageRefusal } from '@/lib/package-components';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { parseSalesSource } from '@/lib/sales-source';
import { ensureReturnApproverColumns } from '@/lib/return-approver';
import { openInvoiceBalance, openInvoiceSql } from '@/lib/customer-balance';

export async function GET(request: NextRequest) {
  try {
    // The list selects pt.approved_by_name; on a terminal that has not run
    // migration 154 that would fail the whole page. Cached after the first call.
    const hasApprover = await ensureReturnApproverColumns();
    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get('startDate'); // yyyy-MM-dd
    const endDate = searchParams.get('endDate');     // yyyy-MM-dd
    // 0-23: one hour of the day, for an hourly Sales by Date row.
    const hourParam = searchParams.get('hour');
    const hour = hourParam !== null && /^\d{1,2}$/.test(hourParam) ? Number(hourParam) : null;
    const terminalId = searchParams.get('terminalId');
    const productId = searchParams.get('productId'); // Filter by product content
    const status = searchParams.get('status');       // 'Paid', 'Voided', 'Returned'
    const paymentMethod = searchParams.get('paymentMethod');
    const customer = searchParams.get('customer');
    const cashier = searchParams.get('cashier');
    // pos | backoffice | all (default). See lib/sales-source.ts.
    const source = parseSalesSource(searchParams.get('source'));
    const reference = searchParams.get('reference');
    const search = searchParams.get('search');
    // Only sales tendered with more than one payment row (cash + card, etc.).
    // This is what the old Split Payments report listed; it is now a filter on
    // Sales Summary. A split only exists on a POS sale, so it drops the
    // back-office source below.
    const splitOnly = searchParams.get('splitOnly') === 'true';
    // Callers that total the rows themselves (Merchandise Credits fetches the
    // whole range and sums client-side) pass lite=true to skip the two queries
    // that exist only for the response's `totals` and `pagination`. The totals
    // query aggregates every pos_transaction_items row in the database, not just
    // the matching ones, so it grows with the store's whole history; measured at
    // 64k transactions it took ~4s and the count another ~2s, for figures that
    // page never read. In lite mode `totals` is null and `pagination` describes
    // only the rows returned.
    const lite = searchParams.get('lite') === 'true';
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '50');
    const offset = (page - 1) * limit;

    let baseSql = `
      SELECT
        pt.id as pos_transaction_id,
        pt.sale_id,
        pt.order_number,
        pt.si_number,
        pt.mc_number,
        pt.transaction_type,
        pt.subtotal,
        pt.discount_amount,
        pt.tax_amount,
        pt.total_amount,
        pt.payment_method,
        pt.transaction_time,
        pt.void_reason,
        pt.notes,
        ${hasApprover ? 'pt.approved_by_name' : 'NULL'} AS approved_by_name,
        pt.payment_status,
        pt.user_id,
        u.display_name as cashier_name,
        pt.terminal_id,
        term.name as terminal_name,
        st.customer_id,
        st.reference,
        st.receipt_number,
        st.si_number as sales_trans_si_number,
        st.transaction_source,
        c.name as customer_name,
        c.contact_number as customer_contact,
        st.status as sale_status,
        orig_pt.order_number as original_order_number,
        orig_pt.si_number as original_si_number,
        orig_pt.transaction_time as original_transaction_time,
        orig_u.display_name as original_cashier_name,
        pd.gateway_reference as payment_reference
      FROM pos_transactions pt
      LEFT JOIN users u ON pt.user_id = u.uid
      LEFT JOIN pos_terminals term ON pt.terminal_id = term.id
      LEFT JOIN sales_transactions st ON pt.sale_id = st.id
      LEFT JOIN customers c ON st.customer_id = c.id
      LEFT JOIN pos_transactions orig_pt ON (pt.transaction_type = 'return' AND pt.sale_id = orig_pt.sale_id AND orig_pt.transaction_type = 'sale')
      LEFT JOIN users orig_u ON orig_pt.user_id = orig_u.uid
      LEFT JOIN payment_details pd ON pt.payment_details_id = pd.id
      WHERE 1=1
    `;

    const params: any[] = [];
    let whereClause = '';

    if (productId) {
      // If filtering by product, we need to join with pos_transaction_items to check existence
      whereClause += ` AND EXISTS (SELECT 1 FROM pos_transaction_items pti WHERE pti.pos_transaction_id = pt.id AND pti.product_id = ?)`;
      params.push(productId);
    }

    // Range form of "DATE(transaction_time) between startDate and endDate".
    // Wrapping the column in DATE() hides it from idx_transaction_time, so every
    // request scanned all of pos_transactions however narrow the range; the
    // bare-column form is a range scan. DATE(?) on the parameter side keeps the
    // old meaning if a caller ever sends a timestamp instead of yyyy-MM-dd.
    if (startDate) {
      whereClause += ' AND pt.transaction_time >= DATE(?)';
      params.push(startDate);
    }
    if (endDate) {
      whereClause += ' AND pt.transaction_time < DATE_ADD(DATE(?), INTERVAL 1 DAY)';
      params.push(endDate);
    }
    if (hour !== null) {
      whereClause += ' AND HOUR(pt.transaction_time) = ?';
      params.push(hour);
    }
    if (terminalId && terminalId !== 'all') {
      whereClause += ' AND pt.terminal_id = ?';
      params.push(terminalId);
    }
    
    // Voided sales are excluded from this endpoint entirely (list, count, and totals) —
    // the Sales Transactions page is not where voids are reviewed; that's the dedicated
    // Post Void module (/sales/voids, backed by /api/sales/voids-report). A voided sale
    // still carries transaction_type = 'sale' on its pos_transactions row (nothing ever
    // retypes it, see void-transaction/route.ts), so the exclusion has to key off
    // sales_transactions.status, not transaction_type.
    whereClause += " AND COALESCE(st.status, '') NOT IN ('Voided', 'Void')";

    // Training sales are rehearsals, not revenue: checkout gives them no BIR
    // number, and Sales by Date, Fiscal Year and the X/Z-readings all leave
    // them out (posSaleSql). Nothing here did, so a training sale inflated the
    // cards and listed as a real sale. Excluded the same way voids are.
    whereClause += ' AND COALESCE(pt.is_training, 0) = 0';

    // Status filter: tricky because pos_transactions has 'transaction_type' (sale, void, return)
    // while sales_transactions has 'status' (Paid, Returned, Void).
    if (status) {
      if (status === 'Returned') {
         whereClause += " AND (pt.transaction_type = 'return' OR st.status = 'Returned')";
      } else if (status === 'Paid') {
         whereClause += " AND (pt.transaction_type = 'sale' AND st.status = 'Paid')";
      } else {
         whereClause += ' AND st.status = ?';
         params.push(status);
      }
    }

    if (paymentMethod && paymentMethod !== 'all') {
      whereClause += ' AND pt.payment_method = ?';
      params.push(paymentMethod);
    }
    if (customer) {
      whereClause += ' AND c.name LIKE ?';
      params.push(`%${customer}%`);
    }
    if (cashier && cashier !== 'all') {
      whereClause += ' AND u.display_name = ?';
      params.push(cashier);
    }
    if (reference) {
      whereClause += ' AND (pt.order_number LIKE ? OR pt.si_number LIKE ? OR st.reference LIKE ? OR st.receipt_number LIKE ?)';
      params.push(`%${reference}%`, `%${reference}%`, `%${reference}%`, `%${reference}%`);
    }
    if (search) {
      whereClause += ' AND (pt.id LIKE ? OR pt.order_number LIKE ? OR pt.si_number LIKE ? OR st.receipt_number LIKE ? OR st.reference LIKE ? OR c.name LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    // Source filter. 'backoffice' removes the POS source (`1=0` rather than
    // skipping the clause: whereClause feeds the count, totals and page keys,
    // so one predicate keeps all three consistent).
    if (source === 'backoffice') {
      whereClause += ' AND 1=0';
    }

    if (splitOnly) {
      whereClause += ' AND pt.id IN (SELECT transaction_id FROM payment_details GROUP BY transaction_id HAVING COUNT(*) > 1)';
    }

    // BACK-OFFICE INVOICES. A sales invoice keyed in on Sales > Invoices writes
    // sales_invoices only, never pos_transactions, so everything above is blind
    // to it. It is listed here as a second source, filtered by the same inputs.
    // See lib/backoffice-sales.ts for what counts as one (and why a Pending
    // invoice does).
    //
    // Filters that can only be satisfied by a till EXCLUDE the back-office
    // source rather than being ignored, otherwise "Terminal 2" or "cashier Ana"
    // would still list invoices nobody rang up on a terminal:
    //   terminal, cashier  -> a back-office invoice has neither
    //   status = Returned  -> returns are POS events; an invoice is never one
    const includeBackoffice =
      !(terminalId && terminalId !== 'all') &&
      !(cashier && cashier !== 'all') &&
      status !== 'Returned' &&
      source !== 'pos' &&
      !splitOnly;

    const boParams: any[] = [];
    let boWhere = `WHERE ${backofficeInvoiceSql('sinv')}`;
    if (includeBackoffice) {
      if (productId) {
        boWhere += ` AND EXISTS (SELECT 1 FROM sales_invoice_items sii WHERE sii.sales_invoice_id = sinv.id AND sii.product_id = ?)`;
        boParams.push(productId);
      }
      // invoice_date is the accounting date typed on the invoice form, and is
      // what Sales by Date buckets back-office sales by, so the two agree.
      if (startDate) {
        boWhere += ' AND DATE(sinv.invoice_date) >= ?';
        boParams.push(startDate);
      }
      if (endDate) {
        boWhere += ' AND DATE(sinv.invoice_date) <= ?';
        boParams.push(endDate);
      }
      if (hour !== null) {
        // The same hour Sales by Date files an invoice under.
        boWhere += ' AND HOUR(sinv.created_at) = ?';
        boParams.push(hour);
      }
      if (status && status !== 'Paid') {
        boWhere += ' AND sinv.status = ?';
        boParams.push(status);
      } else if (status === 'Paid') {
        boWhere += " AND sinv.status = 'Paid'";
      }
      if (paymentMethod && paymentMethod !== 'all') {
        boWhere += ' AND sinv.payment_method = ?';
        boParams.push(paymentMethod);
      }
      if (customer) {
        boWhere += ' AND bc.name LIKE ?';
        boParams.push(`%${customer}%`);
      }
      if (reference) {
        boWhere += ' AND (sinv.id LIKE ? OR sinv.reference LIKE ? OR sinv.receipt_number LIKE ?)';
        boParams.push(`%${reference}%`, `%${reference}%`, `%${reference}%`);
      }
      if (search) {
        boWhere += ' AND (sinv.id LIKE ? OR sinv.reference LIKE ? OR sinv.receipt_number LIKE ? OR bc.name LIKE ?)';
        boParams.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }
    }
    // When excluded, the invoice leg simply contributes nothing.
    const BO_TIME = 'TIMESTAMP(sinv.invoice_date, TIME(sinv.created_at))';

    // Voided rows are already gone from whereClause above. Returned rows still pass
    // through (Merchandise Credits explicitly requests status=Returned from this same
    // endpoint), so the totals still need their own carve-out: skip the sale-only
    // exclusion when the caller explicitly asked to see that status's own totals,
    // otherwise a return would zero out its own "returned amount" summary.
    let totalsWhereClause = whereClause;
    const totalsParams = [...params];
    if (status !== 'Returned') {
      // Return rows are INCLUDED (they carry negative amounts and a negative
      // cost), so the cards are net of returns and agree with By Product, Sales
      // by Date and Fiscal Year. See lib/profit.ts.
      totalsWhereClause += " AND pt.transaction_type IN ('sale', 'return') AND COALESCE(st.status, '') NOT IN ('Returned', 'Cancelled')";
    }

    // 1. Get total count
    const countSql = `SELECT COUNT(*) as total FROM pos_transactions pt 
                      LEFT JOIN sales_transactions st ON pt.sale_id = st.id 
                      WHERE 1=1 ${whereClause}`;
    // Re-use params for count query, but we need to ensure joint tables are available if referenced in whereClause
    // The simplified count query above assumes we only need joins if they are used in filtering.
    // However, the WHERE clause uses 'st' alias, so we must include the JOINs in the count query too.
    const fullCountSql = `
      SELECT COUNT(*) as total
      FROM pos_transactions pt
      LEFT JOIN users u ON pt.user_id = u.uid
      LEFT JOIN pos_terminals term ON pt.terminal_id = term.id
      LEFT JOIN sales_transactions st ON pt.sale_id = st.id
      LEFT JOIN customers c ON st.customer_id = c.id
      WHERE 1=1 ${whereClause}
    `;

    // The five reads below (count, back-office count, totals, back-office
    // totals, page keys) are independent: each needs only the filters. They are
    // all issued before the first await and joined once, so wall time is the
    // slowest of them, not the sum. Over Railway that saves ~88ms per avoided
    // round trip. `launch` marks a promise handled so that one rejecting while
    // another is still being awaited cannot surface as an unhandled rejection;
    // Promise.all below still rethrows it into the route's catch.
    const launch = <T,>(p: Promise<T>): Promise<T> => {
      p.catch(() => {});
      return p;
    };
    const countP: Promise<any> = lite ? Promise.resolve([]) : launch(query(fullCountSql, params));

    // Back-office invoices count toward the same pagination, so a page is
    // sized over BOTH sources and the page count matches what the list shows.
    const boFrom = `
      FROM sales_invoices sinv
      LEFT JOIN customers bc ON sinv.customer_id = bc.id
      ${boWhere}`;
    const boCountP: Promise<any> = includeBackoffice
      ? launch(query(`SELECT COUNT(*) AS total ${boFrom}`, boParams))
      : Promise.resolve([]);

    // 1b. Get aggregate totals across ALL matching rows (not just the current page).
    // Mirrors the per-row cost/profit calc below (cost from item*qty joined via
    // pos_transaction_items, profit = total - cost - tax) but summed in SQL so the
    // summary cards reflect the whole filtered date range, not one page of results.
    const totalsSql = `
      SELECT
        COALESCE(SUM(pt.discount_amount), 0) as discounts,
        COALESCE(SUM(pt.total_amount), 0) as revenue,
        COALESCE(SUM(pt.tax_amount), 0) as vatAmount,
        COALESCE(SUM(pt.total_amount - pt.tax_amount), 0) as vatableSales,
        COALESCE(SUM(CASE WHEN pt.payment_method = 'Account' THEN pt.total_amount ELSE 0 END), 0) as accountPayments,
        -- Cost per SELLING unit; see lib/cost-of-sale.ts. Prefers the
        -- sale_items snapshot for the same reason as the per-item query
        -- below: pos_transaction_items has no cost_at_sale, and falling back
        -- to products.cost reports today's cost against a filed sale. These
        -- two must agree or the summary contradicts the rows under it.
        --
        -- Correlated subqueries, evaluated once per MATCHING pt row through
        -- idx_pos_transaction_id. This used to be two derived tables
        -- (GROUP BY pos_transaction_id / GROUP BY reference) joined on, which
        -- MySQL materialises over the WHOLE table before the date filter can
        -- apply: ~4s at 64k transactions, growing with the store's history.
        COALESCE(SUM((
          SELECT SUM(pti.quantity * COALESCE(
                   ${unitCostExpr('si', 'p', { hasCostAtSale: true })},
                   ${unitCostExpr('pti', 'p', { hasCostAtSale: false })}
                 ))
          FROM pos_transaction_items pti
          LEFT JOIN products p ON pti.product_id = p.id
          LEFT JOIN sale_items si ON pti.sale_item_id = si.id
          WHERE pti.pos_transaction_id = pt.id
        )), 0) as cost,
        -- What POS charge sales still owe, from their sales_invoices mirror
        -- (see owedByReference below). Counted on the SALE row only. Uses the
        -- (transaction_source, reference) index from migration 156.
        COALESCE(SUM(CASE WHEN pt.transaction_type = 'sale' THEN (
          SELECT SUM(mi.total - COALESCE(mi.amount_paid, 0))
          FROM sales_invoices mi
          WHERE mi.transaction_source = 'POS' AND mi.reference = st.reference
            AND ${openInvoiceSql('mi')}
        ) END), 0) as posOwed,
        -- Sales only. A return is a row in this list but not a transaction of
        -- its own; counting it made the Transactions card read one higher than
        -- Sales by Date, Analysis and Fiscal Year for the same period.
        COALESCE(SUM(CASE WHEN pt.transaction_type = 'sale' THEN 1 ELSE 0 END), 0) as saleCount
      FROM pos_transactions pt
      LEFT JOIN users u ON pt.user_id = u.uid
      LEFT JOIN pos_terminals term ON pt.terminal_id = term.id
      LEFT JOIN sales_transactions st ON pt.sale_id = st.id
      LEFT JOIN customers c ON st.customer_id = c.id
      WHERE 1=1 ${totalsWhereClause}
    `;
    const totalsP: Promise<any> = lite ? Promise.resolve([]) : launch(query(totalsSql, totalsParams));

    // Back-office invoices, summed in SQL over every match (not just this
    // page). Unlike a POS sale they can be unpaid, so they are the only rows
    // that carry a balance: amount_paid is what has actually been collected.
    let boTotalsP: Promise<any> = Promise.resolve([]);
    if (includeBackoffice && !lite) {
      boTotalsP = launch(query(
        `SELECT
           COALESCE(SUM(sinv.total), 0) AS revenue,
           COALESCE(SUM(sinv.vat_amount), 0) AS vat,
           COALESCE(SUM(COALESCE(sinv.amount_paid, 0)), 0) AS paid,
           COALESCE(SUM(CASE WHEN sinv.payment_method = 'Account' THEN sinv.total ELSE 0 END), 0) AS account,
           COALESCE(SUM((SELECT SUM(sii.quantity * ${unitCostExpr('sii', 'p', { hasCostAtSale: true })})
                         FROM sales_invoice_items sii
                         LEFT JOIN products p ON sii.product_id = p.id
                         WHERE sii.sales_invoice_id = sinv.id)), 0) AS cost
         ${boFrom}`,
        boParams
      ));
    }

    // 2. Get paginated data
    // The page is chosen FIRST, over both sources together, from a light key
    // query: (sort time, POS id, invoice id). Only then are the full rows for
    // that page fetched per source. Merging two fully-hydrated, separately
    // paginated lists would give wrong pages; paginating the union is the only
    // way "page 2" means the next 50 newest rows regardless of source.
    //
    // The two id columns are kept SEPARATE (NULL in the other leg) instead of
    // being coalesced into one: pos_transactions.id and sales_invoices.id can
    // differ in collation, and mixing them in one expression fails at runtime.
    const keyParams = [...params];
    let keySql = `
      SELECT pt.transaction_time AS sort_time, pt.id AS pos_id, NULL AS bo_id
      FROM pos_transactions pt
      LEFT JOIN users u ON pt.user_id = u.uid
      LEFT JOIN pos_terminals term ON pt.terminal_id = term.id
      LEFT JOIN sales_transactions st ON pt.sale_id = st.id
      LEFT JOIN customers c ON st.customer_id = c.id
      WHERE 1=1 ${whereClause}`;
    if (includeBackoffice) {
      keySql += `
      UNION ALL
      SELECT ${BO_TIME} AS sort_time, NULL AS pos_id, sinv.id AS bo_id
      ${boFrom}`;
      keyParams.push(...boParams);
    }
    keySql += ' ORDER BY sort_time DESC, pos_id, bo_id LIMIT ? OFFSET ?';
    keyParams.push(limit, offset);
    const pageKeysP: Promise<any> = launch(query(keySql, keyParams));

    // Join point for the five reads started above.
    const [countResult, boCountRows, totalsResult, boTotalsRows, pageKeys]: [any, any, any, any, any[]] = await Promise.all([
      countP, boCountP, totalsP, boTotalsP, pageKeysP,
    ]);

    const posRecords = Number(countResult[0]?.total) || 0;
    const boRecords = includeBackoffice ? Number(boCountRows[0]?.total) || 0 : 0;
    const totalRecords = posRecords + boRecords;
    const totalPages = Math.ceil(totalRecords / limit);

    const totalsRow = totalsResult[0] || {};
    const aggDiscounts = parseFloat(totalsRow.discounts) || 0;
    const aggRevenue = parseFloat(totalsRow.revenue) || 0;
    const aggVatAmount = parseFloat(totalsRow.vatAmount) || 0;
    const aggVatableSales = parseFloat(totalsRow.vatableSales) || 0;
    const aggAccountPayments = parseFloat(totalsRow.accountPayments) || 0;
    const aggCost = parseFloat(totalsRow.cost) || 0;
    const aggPosOwed = parseFloat(totalsRow.posOwed) || 0;
    const aggSaleCount = Number(totalsRow.saleCount) || 0;

    let bo = { revenue: 0, vat: 0, paid: 0, cost: 0, account: 0 };
    if (includeBackoffice && !lite) {
      const r = boTotalsRows[0] || {};
      bo = {
        revenue: parseFloat(r.revenue) || 0,
        vat: parseFloat(r.vat) || 0,
        paid: parseFloat(r.paid) || 0,
        cost: parseFloat(r.cost) || 0,
        account: parseFloat(r.account) || 0,
      };
    }

    const totalRevenue = aggRevenue + bo.revenue;
    const totalCost = aggCost + bo.cost;
    const totals = {
      discounts: aggDiscounts,
      revenue: totalRevenue,
      // A POS sale is paid at the till UNLESS it was charged to the customer's
      // account; what a charge still owes is on its sales_invoices mirror. A
      // back-office invoice is paid only to the extent amount_paid says so.
      amountPaid: aggRevenue - aggPosOwed + bo.paid,
      customerBalance: aggPosOwed + (bo.revenue - bo.paid),
      cost: totalCost,
      grossProfit: profitOf(totalRevenue, totalCost),
      vatableSales: aggVatableSales + (bo.revenue - bo.vat),
      vatAmount: aggVatAmount + bo.vat,
      nonVatSales: 0,
      accountPayments: aggAccountPayments + bo.account,
      // Every back-office invoice is a sale (returns are POS-only rows).
      transactions: aggSaleCount + boRecords,
    };

    const posIds = pageKeys.map((k) => k.pos_id).filter(Boolean);
    const boIds = pageKeys.map((k) => k.bo_id).filter(Boolean);

    const transactions: any[] = posIds.length > 0
      ? await query(`${baseSql} AND pt.id IN (${posIds.map(() => '?').join(',')})`, posIds)
      : [];
    
    // Fetch items for these transactions
    let transactionItems: any[] = [];
    let paymentRowsAll: any[] = [];
    if (transactions.length > 0) {
        const transactionIds = transactions.map((t: any) => t.pos_transaction_id);
        const placeholders = transactionIds.map(() => '?').join(',');
        
        const itemsSql = `
            SELECT 
                pti.id,
                pti.pos_transaction_id,
                pti.product_id,
                pti.product_name,
                pti.quantity,
                pti.unit_price,
                pti.line_total,
                pti.discount_percentage,
                pti.discount_amount,
                -- Per SELLING unit, to sit consistently beside unit_price and
                -- quantity on the same line. See lib/cost-of-sale.ts.
                --
                -- Costed from the joined sale_items row, NOT from pti alone:
                -- pos_transaction_items has no cost_at_sale column, so costing
                -- pti directly falls back to products.cost — today's cost, not
                -- the cost on the day of the sale. That made this detail
                -- disagree with the profit on the report row above it, which is
                -- built from cost_at_sale. si.quantity is in the same selling
                -- units as pti.quantity, so the snapshot needs no rescaling.
                COALESCE(
                  ${unitCostExpr('si', 'p', { hasCostAtSale: true })},
                  ${unitCostExpr('pti', 'p', { hasCostAtSale: false })}
                ) as product_cost,
                p.description,
                p.unit_of_measure
            FROM pos_transaction_items pti
            LEFT JOIN products p ON pti.product_id = p.id
            LEFT JOIN sale_items si ON pti.sale_item_id = si.id
            WHERE pti.pos_transaction_id IN (${placeholders})
        `;
        
        // Payments depend only on the transaction ids too, so they run beside
        // the items instead of after them: one fewer serial round trip.
        [transactionItems, paymentRowsAll] = await Promise.all([
          query(itemsSql, transactionIds),
          query(
            `SELECT transaction_id, payment_method, amount_tendered, gateway_reference, points_used, change_given
               FROM payment_details
              WHERE transaction_id IN (${placeholders})
              ORDER BY created_at, id`,
            transactionIds
          ),
        ]);
    }

    // Every tender row per transaction, so a split sale shows its breakdown
    // (Cash 500 + GCash 300) instead of just the first method.
    const paymentsByTransaction: Record<string, any[]> = {};
    {
      for (const pr of paymentRowsAll) {
        (paymentsByTransaction[pr.transaction_id] ||= []).push({
          method: pr.payment_method,
          amount: parseFloat(pr.amount_tendered) || 0,
          reference: pr.gateway_reference || null,
          pointsUsed: pr.points_used ? Number(pr.points_used) : null,
          changeGiven: parseFloat(pr.change_given) || 0,
        });
      }
    }

    // Group items by transaction ID
    const itemsByTransaction: Record<string, any[]> = {};
    transactionItems.forEach((item: any) => {
        if (!itemsByTransaction[item.pos_transaction_id]) {
            itemsByTransaction[item.pos_transaction_id] = [];
        }
        itemsByTransaction[item.pos_transaction_id].push({
            id: item.id,
            productId: item.product_id,
            productName: item.product_name,
            description: item.description, // Added description
            quantity: item.quantity,
            price: parseFloat(item.unit_price) || 0,
            total: parseFloat(item.line_total) || 0,
            cost: parseFloat(item.product_cost) || 0,
            discount: parseFloat(item.discount_amount) || 0,
            unitOfMeasure: item.unit_of_measure
        });
    });
    
    // What each POS sale still owes. A Charge sale is NOT paid at the till:
    // checkout mirrors it into sales_invoices (transaction_source 'POS', same
    // reference) and customer payments settle that mirror. Reading this as
    // "paid in full" made every charge sale show Balance 0, and Sales by
    // Customer show no outstanding balance at all. openInvoiceBalance keeps the
    // customer pages' rule: a cancelled or settled invoice owes nothing.
    // One lookup per page; sales_invoices.reference has no index.
    const owedByReference = new Map<string, number>();
    const saleRefs = Array.from(new Set(
      transactions
        .filter((t: any) => t.transaction_type === 'sale' && t.reference)
        .map((t: any) => String(t.reference))
    ));
    for (let i = 0; i < saleRefs.length; i += 5000) {
      const chunk = saleRefs.slice(i, i + 5000);
      const mirrors: any[] = await query(
        `SELECT reference, status, total, amount_paid FROM sales_invoices
          WHERE transaction_source = 'POS' AND reference IN (${chunk.map(() => '?').join(',')})`,
        chunk
      );
      for (const m of mirrors) {
        const ref = String(m.reference);
        owedByReference.set(ref, (owedByReference.get(ref) || 0) + openInvoiceBalance(m));
      }
    }

    // Transform logic if needed
    const posData = transactions.map((row: any) => {
      const totalAmount = parseFloat(row.total_amount) || 0;
      const taxAmount = parseFloat(row.tax_amount) || 0;
      const discountAmount = parseFloat(row.discount_amount) || 0;
      const subtotal = parseFloat(row.subtotal) || totalAmount;
      
      // Get items for this transaction
      const items = itemsByTransaction[row.pos_transaction_id] || [];
      
      // Calculate total cost and profit based on items
      const calculatedCost = items.reduce((sum: number, item: any) => sum + (item.cost * item.quantity), 0);
      const calculatedProfit = profitOf(totalAmount, calculatedCost); // Profit = Sales - Cost (see lib/profit.ts)

      // Calculate vatable sales (total minus VAT)
      const vatableSales = totalAmount - taxAmount;
      // For now, non-vat sales is 0 (all sales are VAT-inclusive)
      const nonVatSales = 0;
      
      // A return row shares its sale's reference; giving it the balance too
      // would count what is owed twice. Only the sale row carries it.
      const balance = row.transaction_type === 'sale'
        ? Math.round((owedByReference.get(String(row.reference)) || 0) * 100) / 100
        : 0;
      const amountPaid = totalAmount - balance;

      // SI No. with fallback to legacy fields
      const siNumber = row.si_number || row.sales_trans_si_number || row.receipt_number || row.order_number;

      return {
        id: row.sale_id,
        reference: row.reference,
        transactionSource: row.transaction_source || 'POS',
        siNumber: siNumber, // Primary field: SI Number (consolidated)
        // Merchandise Credit number — only set on returns issued after MC
        // numbering was added. NULL on historical returns (see migration 099).
        mcNumber: row.mc_number || null,
        orderNumber: row.order_number, // Legacy field (kept for 90 days)
        receiptNo: row.receipt_number, // Legacy field (kept for 90 days)
        posTransactionId: row.pos_transaction_id,
        date: row.transaction_time,
        total: totalAmount,
        subtotal: subtotal,
        discount: discountAmount,
        taxAmount: taxAmount,
        vatableSales: vatableSales,
        nonVatSales: nonVatSales,
        amountPaid: amountPaid,
        balance: balance,
        cost: calculatedCost,
        profit: calculatedProfit,
        notes: row.notes || '',
        paymentStatus: row.payment_status || 'completed',
        status: row.sale_status || (row.transaction_type === 'sale' ? 'Paid' : row.transaction_type === 'return' ? 'Returned' : 'Voided'),
        transactionType: row.transaction_type,
        paymentMethod: row.payment_method,
        paymentReference: row.payment_reference,
        payments: paymentsByTransaction[row.pos_transaction_id] || [],
        customer: {
          id: row.customer_id,
          name: row.customer_name || 'Walk-in Customer',
          contactNumber: row.customer_contact
        },
        cashier: row.cashier_name || 'N/A',
        terminal: row.terminal_name || 'N/A',
        items: items, // Attach items
        // Original sale information (for returns)
        // Prefer the original sale's real SI number; fall back to sales_transactions
        // SI, then legacy order_number, so the credit report matches the receipt.
        originalSINumber: row.original_si_number || row.sales_trans_si_number || row.original_order_number || null,
        originalOrderNumber: row.original_order_number || null,
        originalTransactionTime: row.original_transaction_time || null,
        originalCashierName: row.original_cashier_name || null,
        // Who authorised a return (POS return-authorization prompt); null when
        // none was recorded. See migration 154.
        approvedByName: row.approved_by_name || null,
      };
    });

    // ---- Back-office invoices on this page -------------------------------
    // Shaped like a POS row so every consumer (Sales Transactions, Sales
    // Details, the Sales by Date drill-down, exports) renders it unchanged.
    // posTransactionId is left undefined: they all key rows by
    // `posTransactionId || id`, and an invoice has no POS transaction.
    let boData: any[] = [];
    if (boIds.length > 0) {
      const boPh = boIds.map(() => '?').join(',');
      const boRows: any[] = await query(
        `SELECT sinv.id, sinv.reference, sinv.receipt_number, sinv.customer_id, sinv.total,
                sinv.vat_amount, COALESCE(sinv.amount_paid, 0) AS amount_paid, sinv.payment_method,
                sinv.payment_reference, sinv.status, sinv.notes,
                ${BO_TIME} AS tx_time,
                bc.name AS customer_name, bc.contact_number AS customer_contact
         FROM sales_invoices sinv
         LEFT JOIN customers bc ON sinv.customer_id = bc.id
         WHERE sinv.id IN (${boPh})`,
        boIds
      );
      const boItemRows: any[] = await query(
        `SELECT sii.id, sii.sales_invoice_id, sii.product_id, sii.product_name, sii.quantity, sii.price,
                ${unitCostExpr('sii', 'p', { hasCostAtSale: true })} AS product_cost,
                p.description, p.unit_of_measure
         FROM sales_invoice_items sii
         LEFT JOIN products p ON sii.product_id = p.id
         WHERE sii.sales_invoice_id IN (${boPh})
         ORDER BY sii.created_at ASC`,
        boIds
      );
      const boItemsByInvoice: Record<string, any[]> = {};
      boItemRows.forEach((it: any) => {
        const qty = parseFloat(it.quantity) || 0;
        const price = parseFloat(it.price) || 0;
        (boItemsByInvoice[it.sales_invoice_id] ||= []).push({
          id: it.id,
          productId: it.product_id,
          productName: it.product_name,
          description: it.description,
          quantity: it.quantity,
          price,
          total: price * qty,
          cost: parseFloat(it.product_cost) || 0,
          discount: 0,
          unitOfMeasure: it.unit_of_measure,
        });
      });

      boData = boRows.map((row: any) => {
        const total = parseFloat(row.total) || 0;
        const vat = parseFloat(row.vat_amount) || 0;
        const amountPaid = parseFloat(row.amount_paid) || 0;
        const items = boItemsByInvoice[row.id] || [];
        const cost = items.reduce((sum: number, it: any) => sum + it.cost * it.quantity, 0);
        // No BIR SI number: those are issued at a terminal. The SI No. column
        // carries the invoice's own REFERENCE instead, the same number the
        // Sales Invoices page lists, so a back-office row here can be matched
        // to its invoice there. receipt_number is a separate counter (000002
        // for INV-001012) and was misleading in this column.
        // The "INV-" prefix is dropped for display (001012, not INV-001012);
        // `reference` below still carries the full value for search/export.
        const docNo = String(row.reference || row.receipt_number || row.id).replace(/^INV-?/i, '');
        return {
          id: row.id,
          reference: row.reference,
          transactionSource: 'Backoffice',
          siNumber: docNo,
          mcNumber: null,
          // Report pages (Sales Summary, Returns, ...) print orderNumber as
          // the row's number and show 'N/A' when it is empty, which is how a
          // back-office sale came out with no reference at all. An invoice has
          // no POS order number, so its reference stands in.
          orderNumber: docNo,
          receiptNo: row.receipt_number,
          posTransactionId: undefined,
          date: row.tx_time,
          total,
          subtotal: total - vat,
          discount: 0,
          taxAmount: vat,
          vatableSales: total - vat,
          nonVatSales: 0,
          amountPaid,
          balance: Math.max(0, total - amountPaid),
          cost,
          profit: profitOf(total, cost),
          notes: row.notes || '',
          paymentStatus: row.status === 'Paid' ? 'completed' : 'pending',
          status: row.status,
          transactionType: 'sale',
          paymentMethod: row.payment_method,
          paymentReference: row.payment_reference,
          customer: {
            id: row.customer_id,
            name: row.customer_name || 'Walk-in Customer',
            contactNumber: row.customer_contact,
          },
          cashier: 'N/A',
          terminal: 'N/A',
          items,
          originalSINumber: null,
          originalOrderNumber: null,
          originalTransactionTime: null,
          originalCashierName: null,
          approvedByName: null,
        };
      });
    }

    // Restore the page's order (newest first) across both sources.
    const posById = new Map(posData.map((d: any) => [d.posTransactionId, d]));
    const boById = new Map(boData.map((d: any) => [d.id, d]));
    const data = pageKeys
      .map((k) => (k.pos_id ? posById.get(k.pos_id) : boById.get(k.bo_id)))
      .filter(Boolean);

    return NextResponse.json({
      success: true,
      data,
      totals: lite ? null : totals,
      pagination: lite
        ? { page, limit, totalRecords: data.length, totalPages: 1 }
        : { page, limit, totalRecords, totalPages }
    });

  } catch (error) {
    console.error('Error fetching POS transactions:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch transactions' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      items,
      customer,
      paymentMethod,
      totalDue,
      userId,
      shiftId,
      terminalId,
      notes,
      amountTendered,
      change
    } = body;

    // Validation
    if (!items || items.length === 0) {
      return NextResponse.json({ success: false, error: 'No items in transaction' }, { status: 400 });
    }

    // Packages are sold from the POS only. Refused before any number is allocated.
    await assertNoPackages(items.map((item: any) => item.id).filter(Boolean), PACKAGE_SALES_REFUSAL);

    // Default User ID if not provided (safety check, though API users should provide it)
    const finalUserId = userId || 'api_user'; 

    // Generate IDs
    const saleId = `SALE-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const posTransId = `PT-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const paymentDetailsId = `PD-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const auditLogId = `PAL-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;

    return await withTransaction(async (connection) => {
      // 1. Log payment initiation
      await connection.query(`
        INSERT INTO payment_audit_log (
          id, transaction_id, payment_method, action, status, amount, user_id, created_at
        ) VALUES (?, ?, ?, 'initiated', 'pending', ?, ?, NOW())
      `, [auditLogId, posTransId, paymentMethod, totalDue, finalUserId]);

      // Generate sequential reference (INV-XXXXXX)
      const nextRefVal = await getNextReference('sales_invoice');
      const sequentialRef = `INV-${nextRefVal.toString().padStart(6, '0')}`;
      
      // Get terminal specific receipt (OR)
      const receiptNo = await getNextReceiptNumber(terminalId);

      // 2. Insert into sales_transactions
      const insertSaleSql = `
        INSERT INTO sales_transactions (
          id, reference, receipt_number, customer_id, invoice_date, date, total, payment_method, status, transaction_source, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, CURDATE(), CURDATE(), ?, ?, 'Paid', 'POS', ?, NOW(), NOW())
      `;
      await connection.query(insertSaleSql, [
        saleId,
        sequentialRef,
        receiptNo,
        (customer && customer.id !== 'walk-in') ? customer.id : null,
        totalDue,
        paymentMethod,
        notes || 'API Sale'
      ]);

      // 3. Insert into sale_items and update stock
      const { oversellBlock } = await getBatchCostingSettings(connection);

      const insertItemSql = `
        INSERT INTO sale_items (
          id, sale_id, product_id, product_name, quantity, price, cost_at_sale, batch_source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
      `;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const itemId = `${saleId}-ITEM-${i + 1}`;

        const [prodRows]: any = await connection.query(
          'SELECT id, type, cost FROM products WHERE id = ?',
          [item.id]
        );
        const prod = prodRows?.[0];
        const itemIsService = prod ? isService(prod) : false;

        // --- BATCH COSTING: FIFO Deduction ---
        // Services have no batches; cost comes from the product's fixed cost.
        let deduction: { weightedAvgCost: number; splits: any[]; costUnknown: boolean };
        if (itemIsService) {
          deduction = {
            weightedAvgCost: prod?.cost != null ? parseFloat(prod.cost) : 0,
            splits: [],
            costUnknown: prod?.cost == null,
          };
        } else {
          deduction = await deductFromBatches(item.id, item.quantity, oversellBlock, connection);
        }

        await connection.query(insertItemSql, [
          itemId,
          saleId,
          item.id,
          item.name,
          item.quantity,
          item.price,
          // NULL, not 0, when no cost was on record: a 0 snapshot would freeze
          // this line at 100% margin, since reports only fall back to
          // products.cost for a NULL. Mirrors lib/pos/process-sale-leg.ts.
          deduction.costUnknown ? null : deduction.weightedAvgCost,
          // NULL rather than "[]" when no batches were consumed, matching what
          // the POS checkout path writes for services. One logical state, one
          // representation.
          deduction.splits.length > 0 ? JSON.stringify(deduction.splits) : null
        ]);
        // --- END BATCH COSTING ---

        // Stock Deduction Logic (Simplified for API - assumes standard product flow)
        // Note: Full family sync logic from checkout is omitted for brevity unless critical.
        // If critical, we should extract to a shared library.
        // For now, doing direct stock update for the specific product to ensure basic correctness.
        // Services carry no stock — nothing to deduct or log a movement for.
        if (!itemIsService) {
          // Fetch current stock
          // FOR UPDATE: newStock is derived from this read and written back as
          // an absolute value, so without the lock a concurrent sale of the
          // same product reads the same figure and one deduction is lost.
          const [prodResult]: any = await connection.query('SELECT stock FROM products WHERE id = ? FOR UPDATE', [item.id]);
          if (prodResult && prodResult.length > 0) {
              const currentStock = Number(prodResult[0].stock || 0);
              const newStock = currentStock - item.quantity;

              // Record movement
              const movementId = `MOV-${Date.now()}-${i}-${item.id.substring(Math.max(0, item.id.length - 4))}`;
              await connection.query(`
                  INSERT INTO stock_movements (
                      id, product_id, product_name, movement_type,
                      quantity_change, previous_stock, new_stock,
                      reference_id, reference_type, notes
                  ) VALUES (?, ?, ?, 'sale', ?, ?, ?, ?, 'sale', ?)
              `, [movementId, item.id, item.name, -item.quantity, currentStock, newStock, saleId, 'API Sale']);

              // Update product
              await connection.query('UPDATE products SET stock = ? WHERE id = ?', [newStock, item.id]);
          }
        }
      }

      // 4. Insert into sales_invoices (Legacy/Reporting Sync)
      const invoiceId = `INV-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
      

      await connection.query(`
        INSERT INTO sales_invoices (
          id, reference, receipt_number, customer_id, invoice_date, due_date, total, payment_method,
          status, transaction_source, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, CURDATE(), CURDATE(), ?, ?, 'Paid', 'POS', ?, NOW(), NOW())
      `, [
        invoiceId,
        sequentialRef,
        receiptNo,
        (customer && customer.id !== 'walk-in') ? customer.id : null,
        totalDue,
        paymentMethod,
        notes || 'API Sale'
      ]);

      // 5. Insert into pos_transactions
      const insertPosTransSql = `
        INSERT INTO pos_transactions (
          id, sale_id, shift_id, user_id, terminal_id, transaction_type,
          subtotal, tax_amount, discount_amount, total_amount, payment_method, 
          payment_status, payment_details_id, payment_validated_at,
          notes, transaction_time, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?, 'completed', ?, NOW(), ?, NOW(), NOW(), NOW())
      `;
      
      const posNotes = `API Transaction. Tendered: ${amountTendered || totalDue}`;
      
      await connection.query(insertPosTransSql, [
        posTransId,
        saleId,
        shiftId || null,
        finalUserId,
        terminalId || null,
        totalDue, // assuming subtotal = total for simple API calls
        0, // tax placeholder
        0, // discount placeholder
        totalDue,
        paymentMethod,
        paymentDetailsId,
        posNotes
      ]);

      // 6. Insert items into sales_invoice_items and pos_transaction_items
       for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const invoiceItemId = `${invoiceId}-ITEM-${i + 1}`;
        const posItemId = `${posTransId}-DETAIL-${i + 1}`;
        const saleItemId = `${saleId}-ITEM-${i + 1}`; // Match ID generated above logic

        // Sales Invoice Items
        await connection.query(`
          INSERT INTO sales_invoice_items (
            id, sales_invoice_id, product_id, product_name, quantity, price, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, NOW())
        `, [invoiceItemId, invoiceId, item.id, item.name, item.quantity, item.price]);

        // POS Transaction Items
        await connection.query(`
          INSERT INTO pos_transaction_items (
            id, pos_transaction_id, sale_item_id, product_id, product_name, 
            quantity, unit_price, line_total, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
        `, [
          posItemId, 
          posTransId, 
          saleItemId, 
          item.id, 
          item.name, 
          item.quantity, 
          item.price, 
          item.quantity * item.price
        ]);
      }

      // Fetch order number
      const [orderResult]: any = await connection.query('SELECT order_number FROM pos_transactions WHERE id = ?', [posTransId]);
      const orderNumber = orderResult[0]?.order_number;

      return NextResponse.json({
        success: true,
        data: { saleId, posTransId, orderNumber },
        message: 'Transaction created successfully via API'
      });
    });

  } catch (error: any) {
    console.error('Error creating sales transaction:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to create transaction' },
      { status: isPackageRefusal(error) ? 400 : 500 }
    );
  }
}

