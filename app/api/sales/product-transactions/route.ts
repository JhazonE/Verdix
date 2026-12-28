import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/mysql';
import { unitCostExpr } from '@/lib/cost-of-sale';
import { profitOf, lineDateExpr } from '@/lib/profit';
import { backofficeInvoiceSql } from '@/lib/backoffice-sales';
import { posSaleSql } from '@/lib/pos-sales';
import { parseSalesSource } from '@/lib/sales-source';
import { parseTaxType, taxTypeFilterSql } from '@/lib/tax-utils';
import { saleItemRevenueSql } from '@/lib/sale-item-revenue';

/**
 * Every sold LINE in range, one row per transaction per product — the detail
 * behind a sales-by-product report, for ALL of its products at once.
 *
 * `/api/sales/transactions?productId=` answers the same question for a single
 * product, which is what the on-screen expander calls as you open rows. Export
 * needs the detail for every product in the report, and calling that endpoint
 * once per product would mean thousands of round trips against a remote DB —
 * the shape that has already bitten product import and checkout here. So this
 * endpoint does it in ONE query and the client groups the rows by product.
 *
 * Filters mirror `/api/sales/by-product` so the detail matches the report it
 * expands: same date range, same category/brand/cashier/search, same sources.
 */
export async function GET(request: NextRequest) {
  try {
    const sp = new URL(request.url).searchParams;
    const startDate = sp.get('startDate');
    const endDate = sp.get('endDate');
    const terminalId = sp.get('terminalId');
    const category = sp.get('category');
    const brand = sp.get('brand');
    const cashier = sp.get('cashier');
    const reference = sp.get('reference');
    const search = sp.get('search') || '';
    // pos | backoffice | all (default); mirrors /api/sales/by-product.
    const source = parseSalesSource(sp.get('source'));
    const noPos = source === 'backoffice' ? ' AND 1=0' : '';
    // Only POS lines record a tax bucket, so a tax filter drops the invoice and
    // order legs, exactly as /api/sales/by-product does.
    const taxType = parseTaxType(sp.get('taxType'));
    const noBackoffice = source === 'pos' || taxType ? ' AND 1=0' : '';
    // One product, for the on-screen Transaction History. Filtered inside each
    // leg so opening a row does not build every product's lines first.
    const productId = sp.get('productId');
    const onlyProduct = (item: string) => (productId ? ` AND ${item}.product_id = ?` : '');
    // A safety valve, not a pagination scheme: the client wants every line, but
    // an unbounded query against a huge range should fail loudly rather than
    // stream a million rows into a browser. The response says when it trips.
    const maxRows = Math.min(parseInt(sp.get('maxRows') || '50000'), 200000);

    // Bound positionally, in the order the legs below use them.
    const params: any[] = [];
    if (productId) params.push(productId);
    if (taxType) params.push(taxType);
    if (productId) params.push(productId, productId);

    // Mirrors the UNION in /api/sales/by-product. Only the POS leg carries a
    // terminal, cashier or customer; the other two legs fill those with NULL,
    // which is why a terminal filter restricts the result to POS lines.
    const sql = `
      WITH all_lines AS (
        -- POS sales
        SELECT
          'POS' as line_source,
          si.product_id,
          si.quantity,
          si.price,
          -- The amount charged, already net of the line discount.
          ${saleItemRevenueSql('si')} as line_revenue,
          ${unitCostExpr('si', 'p_cost', { hasCostAtSale: true })} as unit_cost,
          GREATEST(0, COALESCE(pti.discount_amount, 0)) as discount_amount,
          ${lineDateExpr('si', 'st.invoice_date')} as transaction_date,
          -- When it happened, for display. invoice_date is a DATE column, so
          -- showing transaction_date printed every sale at 00:00. The filter
          -- stays on transaction_date to keep matching /api/sales/by-product.
          ${lineDateExpr('si', 'COALESCE(pt.transaction_time, TIMESTAMP(st.invoice_date, TIME(st.created_at)))')} as occurred_at,
          pt.order_number as order_number,
          pt.si_number as si_number,
          c.name as customer_name,
          u.display_name as cashier_name,
          pt.terminal_id as terminal_id,
          -- What by-product's Reference filter matches, per source.
          pt.id as reference_no
        FROM sale_items si
        JOIN sales_transactions st ON si.sale_id = st.id
        LEFT JOIN products p_cost ON si.product_id = p_cost.id
        -- transaction_type is constrained for the same reason as in
        -- app/api/sales/by-product/route.ts, whose drill-down this is: a
        -- partly-returned sale has TWO pos_transactions rows for one sale_id
        -- ('sale' and 'return'), so an unconstrained join emits every line of
        -- that sale twice. Here that showed up as duplicate rows in a
        -- product's transaction history (22 sale_items became 27 rows on live
        -- data) and double-counted cost/profit in the exported detail.
        -- pt supplies only si_number, terminal_id and the cashier, none of
        -- which the return row is needed for.
        LEFT JOIN pos_transactions pt ON st.id = pt.sale_id AND pt.transaction_type = 'sale'
        LEFT JOIN users u ON pt.user_id = u.uid
        LEFT JOIN customers c ON st.customer_id = c.id
        LEFT JOIN pos_transaction_items pti ON pti.sale_item_id = si.id
        -- Not status = 'Paid', which dropped Charge sales. See lib/pos-sales.ts.
        WHERE ${posSaleSql('st')}${noPos}${onlyProduct('si')}${taxType ? ` AND ${taxTypeFilterSql('pti')}` : ''}

        UNION ALL

        -- Sales invoices (excluding POS sales, which the leg above already has)
        SELECT
          'Backoffice' as line_source,
          sii.product_id,
          sii.quantity,
          sii.price,
          sii.price * sii.quantity as line_revenue,
          ${unitCostExpr('sii', 'p_cost', { hasCostAtSale: true })} as unit_cost,
          0 as discount_amount,
          sinv.invoice_date as transaction_date,
          TIMESTAMP(sinv.invoice_date, TIME(sinv.created_at)) as occurred_at,
          -- The invoice reference (INV-001012), not its internal id.
          REGEXP_REPLACE(sinv.reference, '^INV-', '') as order_number,
          NULL as si_number,
          c.name as customer_name,
          NULL as cashier_name,
          NULL as terminal_id,
          sinv.reference as reference_no
        FROM sales_invoice_items sii
        JOIN sales_invoices sinv ON sii.sales_invoice_id = sinv.id
        LEFT JOIN products p_cost ON sii.product_id = p_cost.id
        LEFT JOIN customers c ON sinv.customer_id = c.id
        WHERE ${backofficeInvoiceSql('sinv')}${noBackoffice}${onlyProduct('sii')}

        UNION ALL

        -- Sales orders. sales_order_items has no cost_at_sale column, so this
        -- leg can only use the scaled products.cost fallback.
        SELECT
          'Backoffice' as line_source,
          soi.product_id,
          soi.quantity,
          soi.price,
          soi.price * soi.quantity as line_revenue,
          ${unitCostExpr('soi', 'p_cost', { hasCostAtSale: false })} as unit_cost,
          0 as discount_amount,
          so.order_date as transaction_date,
          TIMESTAMP(so.order_date, TIME(so.created_at)) as occurred_at,
          so.reference as order_number,
          NULL as si_number,
          c.name as customer_name,
          NULL as cashier_name,
          NULL as terminal_id,
          so.reference as reference_no
        FROM sales_order_items soi
        JOIN sales_orders so ON soi.sales_order_id = so.id
        LEFT JOIN products p_cost ON soi.product_id = p_cost.id
        LEFT JOIN customers c ON so.customer_id = c.id
        WHERE so.status = 'Paid'${noBackoffice}${onlyProduct('soi')}
      )
      SELECT
        al.line_source,
        al.product_id,
        p.name as product_name,
        COALESCE(al.occurred_at, al.transaction_date) as occurred_at,
        al.order_number,
        al.si_number,
        al.customer_name,
        al.quantity,
        al.price,
        al.line_revenue,
        COALESCE(al.unit_cost, 0) as unit_cost,
        al.discount_amount
      FROM all_lines al
      INNER JOIN products p ON al.product_id = p.id
      LEFT JOIN product_selling_units su ON su.product_id = p.id AND su.is_base = 1
      WHERE 1=1
    `;

    let where = '';
    if (startDate) {
      where += ` AND DATE(al.transaction_date) >= ?`;
      params.push(startDate);
    }
    if (endDate) {
      where += ` AND DATE(al.transaction_date) <= ?`;
      params.push(endDate);
    }
    if (terminalId && terminalId !== 'all') {
      where += ` AND al.terminal_id = ?`;
      params.push(terminalId);
    }
    if (category && category !== 'all') {
      where += ` AND p.category = ?`;
      params.push(category);
    }
    if (brand && brand !== 'all') {
      where += ` AND p.brand = ?`;
      params.push(brand);
    }
    if (cashier && cashier !== 'all') {
      where += ` AND al.cashier_name = ?`;
      params.push(cashier);
    }
    if (reference) {
      where += ` AND al.reference_no LIKE ?`;
      params.push(`%${reference}%`);
    }
    if (search) {
      where += ` AND (p.name LIKE ? OR su.barcode LIKE ? OR p.barcode LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    // Oldest first within a product, so an exported history reads as a ledger.
    // Asking for one more than the cap is how we detect that we hit it.
    const fullSql = `${sql}${where} ORDER BY al.product_id, al.transaction_date ASC, al.occurred_at ASC LIMIT ?`;
    const rows = await query(fullSql, [...params, maxRows + 1]);

    const truncated = rows.length > maxRows;
    const kept = truncated ? rows.slice(0, maxRows) : rows;

    const data = kept.map((r: any) => {
      const quantity = parseFloat(r.quantity) || 0;
      const price = parseFloat(r.price) || 0;
      const unitCost = parseFloat(r.unit_cost) || 0;
      const discount = parseFloat(r.discount_amount) || 0;
      // sale_items.price and line_total are ALREADY net of the line discount
      // (lib/pos/process-sale-leg.ts), so the charged amount is the total as
      // is. The discount is shown beside it, never deducted from it again.
      const total = parseFloat(r.line_revenue) || 0;
      return {
        productId: r.product_id,
        productName: r.product_name,
        source: r.line_source,
        date: r.occurred_at,
        orderNumber: r.order_number != null ? String(r.order_number) : '',
        siNumber: r.si_number != null ? String(r.si_number) : null,
        customerName: r.customer_name || 'Walk-in Customer',
        quantity,
        price,
        unitCost,
        discount,
        total,
        lineCost: unitCost * quantity,
        profit: profitOf(total, unitCost * quantity),
      };
    });

    return NextResponse.json({
      success: true,
      data,
      truncated,
      maxRows,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Error fetching product transaction detail:', error);
    return NextResponse.json(
      {
        success: false,
        error: `Failed to fetch product transaction detail: ${
          error instanceof Error ? error.message : String(error)
        }`,
      },
      { status: 500 }
    );
  }
}
