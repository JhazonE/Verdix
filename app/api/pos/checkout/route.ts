import { writeAudit } from '@/lib/audit-log';
import { NextRequest, NextResponse } from 'next/server';
import { withTransaction, getNextReference, getNextReceiptNumber, getNextSINumber, getNextBirOrNumber, formatSINumber } from '@/lib/mysql';
import { getBatchCostingSettings } from '@/lib/batch-deduction';
import { ensureCustomerCreditColumn } from '@/lib/ensure-customer-credit';
import { query } from '@/lib/mysql';
import { resolveEffectiveTaxType } from '@/lib/tax-utils';
import { processSaleLeg } from '@/lib/pos/process-sale-leg';
import { validateSingleDocumentType } from './mixed-cart-validation';
import { isTerminalLocked, TERMINAL_LOCKED_MESSAGE } from './terminal-lock-check';
import { startCheckoutTimer } from '@/lib/pos/checkout-timing';
import { type SellingUnit } from '@/lib/selling-units';
import { checkCreditLimit, creditLimitMessage } from '@/lib/credit-limit';
import { openInvoiceSql } from '@/lib/customer-balance';
import { allocateLineTotals } from '@/lib/line-allocation';
import { buyerFromCustomer, hasBuyerDetails, normalizeBuyer } from '@/lib/buyer';
import { ensureBuyerColumns } from '@/lib/ensure-buyer-columns';
import { lineMoney, cartTotal } from '@/lib/line-money';
import { lockCartProducts } from '@/lib/pos/checkout-cart-lock';

// Cached per process — the columns can't disappear once ensured, so don't pay
// an INFORMATION_SCHEMA round trip on every checkout.
let posItemsSchemaEnsured = false;

async function ensurePosTransactionItemsSchema() {
  if (posItemsSchemaEnsured) return;
  try {
    const currentColumnsResult = await query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'pos_transaction_items' AND TABLE_SCHEMA = DATABASE()"
    ) as any[];
    const existingColumns = new Set(currentColumnsResult.map((c: any) => c.COLUMN_NAME));

    if (!existingColumns.has('discount_type')) {
      await query("ALTER TABLE pos_transaction_items ADD COLUMN discount_type VARCHAR(50) DEFAULT 'percent'");
      console.log('✅ Added discount_type column to pos_transaction_items');
    }
    if (!existingColumns.has('tax_type')) {
      await query("ALTER TABLE pos_transaction_items ADD COLUMN tax_type VARCHAR(50) DEFAULT 'VAT'");
      console.log('✅ Added tax_type column to pos_transaction_items');
    }
    if (!existingColumns.has('discount_id_number')) {
      await query("ALTER TABLE pos_transaction_items ADD COLUMN discount_id_number VARCHAR(100) DEFAULT NULL");
      console.log('✅ Added discount_id_number column to pos_transaction_items');
    }
    if (!existingColumns.has('discount_holder_name')) {
      await query("ALTER TABLE pos_transaction_items ADD COLUMN discount_holder_name VARCHAR(255) DEFAULT NULL");
      console.log('✅ Added discount_holder_name column to pos_transaction_items');
    }
    if (!existingColumns.has('vat_exemption')) {
      await query("ALTER TABLE pos_transaction_items ADD COLUMN vat_exemption DECIMAL(10,2) NOT NULL DEFAULT 0 AFTER discount_amount");
      console.log('✅ Added vat_exemption column to pos_transaction_items');
    }
    posItemsSchemaEnsured = true;
  } catch (error) {
    console.error('Error ensuring pos_transaction_items schema:', error);
  }
}


export async function POST(request: NextRequest) {
  const timer = startCheckoutTimer();
  try {
    timer.phase('ensureSchema');
    await ensurePosTransactionItemsSchema();
    await ensureCustomerCreditColumn();
    await ensureBuyerColumns();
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
      // Payment-specific data
      paymentDetails,
      amountTendered,
      change,
      // Set by the till when a supervisor has approved a charge that would
      // breach the customer's credit limit. Absent means no approval was
      // given, so an over-limit charge is refused.
      creditLimitOverride
    } = body;
    
    console.log('[POS Checkout] Processing sale:', { itemsCount: items.length, totalDue, paymentMethod });
    items.forEach((it: any) => console.log(`  - Item: ${it.name}, Qty: ${it.quantity}, ID: ${it.id}`));

    if (!items || items.length === 0) {
      return NextResponse.json({ success: false, error: 'No items in transaction' }, { status: 400 });
    }

    if (!userId) {
      return NextResponse.json({ success: false, error: 'User ID is required' }, { status: 400 });
    }

    if (paymentMethod?.toUpperCase() === 'CHARGE' && (!customer || customer.id === 'walk-in')) {
      return NextResponse.json({ success: false, error: 'Customer is required for Charge to Account' }, { status: 400 });
    }

    timer.phase('preflight:terminalLock');
    if (terminalId) {
      const settingsRows: any = await query(
        'SELECT enforce_z_reading_lockout FROM pos_settings LIMIT 1',
        []
      );
      const lockoutEnforced = settingsRows?.[0]?.enforce_z_reading_lockout ?? true;
      if (lockoutEnforced) {
        const terminalRows: any = await query(
          'SELECT business_date_locked_at FROM pos_terminals WHERE id = ?',
          [terminalId]
        );
        if (isTerminalLocked(terminalRows?.[0]?.business_date_locked_at)) {
          return NextResponse.json({ success: false, error: TERMINAL_LOCKED_MESSAGE }, { status: 400 });
        }
      }
    }

    // Determine this cart's single BIR document type (goods vs services) by
    // re-querying products.type fresh — never trust client-supplied type,
    // matching the isService(soldProd) pattern processSaleLeg uses internally
    // for stock/batch-costing.
    timer.phase('preflight:productTypes');
    const productIds = items.map((it: any) => it.id);
    const productTypeRows: any = await query(
      `SELECT id, type FROM products WHERE id IN (${productIds.map(() => '?').join(',')})`,
      productIds
    );
    const typeById = new Map(productTypeRows.map((r: any) => [r.id, r.type]));
    let isServiceSale: boolean;
    try {
      const resolvedType = validateSingleDocumentType(
        items.map((it: any) => ({ type: typeById.get(it.id) }))
      );
      isServiceSale = resolvedType === 'service';
    } catch (e: any) {
      return NextResponse.json({ success: false, error: e.message }, { status: 400 });
    }

    // Generate IDs
    const saleId = `SALE-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const posTransId = `PT-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const paymentDetailsId = `PD-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    const auditLogId = `PAL-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;

    timer.phase('txn:open+settings');
    // Written after the commit, without holding up the till.
    let sold: { saleId: string; description: string } | null = null;
    const response = await withTransaction(async (connection) => {
      // Fetch Loyalty & Training Mode Settings
      const [loyaltyRows]: any = await connection.query(
        'SELECT * FROM loyalty_points_settings LIMIT 1'
      );
      const [posSettingsRows]: any = await connection.query(
        'SELECT is_training_mode, vat_registration FROM pos_settings LIMIT 1'
      );

      const loyaltySettings = loyaltyRows || [];
      const isTrainingMode = posSettingsRows?.[0]?.is_training_mode || false;
      // A non-VAT-registered store cannot charge output VAT. This is the figure that gets
      // persisted and later read back by Z-readings and BIR reports, so the gate has to be
      // applied here and not only in the POS display.
      const vatRegistration = posSettingsRows?.[0]?.vat_registration || 'VAT';
      let eligiblePointsAmount = 0;

      // VAT removed from each statutory VAT-exempt line, computed HERE: the
      // client's own figure is never read (a stripped copy of each item is
      // passed), because this is what gets filed.
      const moneyLines = items.map((it: any) => ({
        price: Number(it.price),
        quantity: Number(it.quantity),
        discount: Number(it.discount) || 0,
        discountType: it.discountType,
        taxType: it.taxType || 'VAT',
      }));
      const exemptions: number[] = moneyLines.map((l: any) => lineMoney(l, vatRegistration).vatExemption);
      // A till still running the page from before VAT removal would send the
      // higher total. Filing lines that disagree with the amount collected is
      // worse than asking the cashier to reload. Thrown before any number is
      // allocated.
      if (exemptions.some((e) => e > 0) && Math.abs(cartTotal(moneyLines, vatRegistration) - Number(totalDue)) > 0.01) {
        throw new Error('The amount due does not match the SC/PWD computation. Reload the POS screen and ring up the sale again.');
      }

      // Log payment initiation

      await connection.query(`
        INSERT INTO payment_audit_log (
          id, transaction_id, payment_method, action, status, amount, user_id, created_at
        ) VALUES (?, ?, ?, 'initiated', 'pending', ?, ?, NOW())
      `, [auditLogId, posTransId, paymentMethod, totalDue, userId]);
      // Generate sequential reference (INV-XXXXXX). All three counters run on
      // THIS transaction: fewer round trips, and a rolled-back sale releases
      // its numbers instead of leaving gaps.
      timer.phase('txn:numbering');
      const nextRefVal = await getNextReference('sales_invoice', connection);
      const sequentialRef = `INV-${nextRefVal.toString().padStart(6, '0')}`;

      // Get terminal specific receipt (OR)
      const receiptNo = await getNextReceiptNumber(terminalId, connection);

      // Get next SI Number (goods) or BIR OR Number (services) — never both.
      // Training-mode sales are excluded from official BIR totals, so they
      // must not burn a real number from either series — doing so would
      // create unexplained jumps in the filed sequence.
      const siNumber = (isTrainingMode || isServiceSale) ? null : await getNextSINumber(connection);
      const birOrNumber = (isTrainingMode || !isServiceSale) ? null : await getNextBirOrNumber(connection);

      const isCharge = typeof paymentMethod === 'string' && paymentMethod.toUpperCase() === 'CHARGE';
      const invoiceStatus = isCharge ? 'Pending' : 'Paid';
      const posPaymentStatus = isCharge ? 'pending' : 'completed';

      // 0. Enforce the customer's credit limit before writing anything.
      //
      // credit_limit was stored, imported, exported and displayed but never
      // checked anywhere, so a customer could charge indefinitely past it.
      // Scoped to charges: a cash or card sale creates no receivable and must
      // never be refused for a credit limit.
      //
      // A limit of 0 or NULL means UNLIMITED — see lib/credit-limit. Every
      // customer in the live database currently has 0, so reading it strictly
      // would have blocked every charge sale the moment this shipped.
      //
      // Done inside the transaction, with the customer row locked, so a
      // second till cannot slip a charge through against the same headroom
      // between this read and the invoice insert. The balance uses the shared
      // open-invoice predicate, so "what they owe" here means the same thing
      // as it does on the Customer Balances page.
      if (isCharge && customer && customer.id !== 'walk-in') {
        const [limitRows]: any = await connection.query(
          'SELECT name, COALESCE(credit_limit, 0) AS credit_limit, COALESCE(credit_balance, 0) AS credit_balance FROM customers WHERE id = ? FOR UPDATE',
          [customer.id]
        );

        if (limitRows && limitRows.length > 0) {
          const row = limitRows[0];
          const [balRows]: any = await connection.query(
            `SELECT COALESCE(SUM(si.total - COALESCE(si.amount_paid, 0)), 0) AS balance
             FROM sales_invoices si
             WHERE si.customer_id = ? AND ${openInvoiceSql('si')}`,
            [customer.id]
          );
          const currentBalance = parseFloat(balRows?.[0]?.balance || 0);

          // Account credit will be applied to this charge further down, so it
          // is not new exposure and must not count against the limit.
          const availableCredit = parseFloat(row.credit_balance) || 0;

          const decision = checkCreditLimit({
            creditLimit: row.credit_limit,
            currentBalance,
            chargeAmount: totalDue,
            creditApplied: Math.min(availableCredit, Number(totalDue) || 0),
          });

          if (!decision.allowed && !creditLimitOverride) {
            // Thrown so withTransaction rolls back: nothing of this sale is
            // written, and the SI number taken above is not consumed.
            const error: any = new Error(creditLimitMessage(decision, row.name));
            error.creditLimitExceeded = true;
            error.creditLimit = decision;
            throw error;
          }
        }
      }

      // 1. Insert into sales_transactions
      const insertSaleSql = `
        INSERT INTO sales_transactions (
          id, reference, receipt_number, si_number, bir_or_number, customer_id, invoice_date, date, total, payment_method, status, transaction_source, notes, is_training, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, CURDATE(), CURDATE(), ?, ?, ?, 'POS', ?, ?, NOW(), NOW())
      `;
      await connection.query(insertSaleSql, [
        saleId,
        sequentialRef,
        receiptNo,
        siNumber,
        birOrNumber,
        (customer && customer.id !== 'walk-in') ? customer.id : null,
        totalDue,
        paymentMethod,
        invoiceStatus,
        notes || 'POS Sale',
        isTrainingMode
      ]);

      // The buyer the invoice was issued to, kept with the sale so a reprint
      // shows it. A client that sends none files what the customer object carries.
      const buyer = body.buyer !== undefined ? normalizeBuyer(body.buyer) : buyerFromCustomer(customer);
      if (hasBuyerDetails(buyer)) {
        await connection.query(
          'UPDATE sales_transactions SET buyer_name = ?, buyer_address = ?, buyer_tin = ?, buyer_business_style = ? WHERE id = ?',
          [buyer.name || null, buyer.address || null, buyer.tin || null, buyer.businessStyle || null, saleId]
        );
      }

      // 2a. Fetch batch costing settings once (do it once before the loop for efficiency)
      // We'll store it in a variable accessible inside the loop.
      let _batchSettings: { repackInherit: boolean; oversellBlock: boolean } | null = null;
      const getBCS = async () => {
        if (!_batchSettings) _batchSettings = await getBatchCostingSettings(connection as any);
        return _batchSettings;
      };

      // The selling unit actually used for each line, resolved once in the loop
      // below and reused verbatim by both line-item inserts. Recording the
      // resolved values (rather than re-reading product_selling_units later)
      // means a future edit to a unit can never change what a past receipt meant.
      const resolvedUnits: { id: string | null; name: string | null; factor: number }[] = [];

      // Loyalty eligibility for every line, fetched in ONE round trip before
      // the loop. This used to be a query per item inside the loop; on a cloud
      // database that paid full network latency per line, so a 10-item basket
      // spent ten round trips resolving two small columns. The data is the same
      // either way — the loyalty rule still keys on the CATEGORY's markup.
      //
      // c.markup_percentage stays qualified: products ALSO has a
      // markup_percentage column (per-product pricing override, migration 117),
      // so the bare name is ambiguous (ER_NON_UNIQ_ERROR).
      // The same fetch also feeds processSaleLeg's per-item product lookup, so
      // one round trip now covers both: the exact column list processSaleLeg
      // selects, plus the two columns the loyalty rule reads.
      timer.phase('txn:cartPrefetch');
      const loyaltyByProductId = new Map<string, any>();
      const baseUnitsByProductId = new Map<string, SellingUnit>();

      // Names for any price levels the cart picked, resolved HERE rather than
      // trusted from the client: price_levels is the table that owns the name,
      // and a stale cart could otherwise file a receipt under a label the
      // level no longer has. One query for the whole cart, in keeping with the
      // rest of this prefetch block; best-effort, because a sale must never
      // fail over a label.
      const priceLevelNameById = new Map<string, string>();
      {
        const pickedLevelIds: string[] = [...new Set(
          items.map((it: any) => it?.priceLevelId).filter(Boolean).map(String) as string[]
        )];
        if (pickedLevelIds.length > 0) {
          try {
            const placeholders = pickedLevelIds.map(() => '?').join(',');
            const [levelRows]: any = await connection.query(
              `SELECT id, name FROM price_levels WHERE id IN (${placeholders})`,
              pickedLevelIds
            );
            for (const row of levelRows || []) priceLevelNameById.set(String(row.id), row.name);
          } catch (levelErr) {
            console.warn('[Checkout] Could not resolve price level names:', levelErr);
          }
        }
      }
      // Take every product row lock this sale needs UP FRONT, in one
      // statement ordered by id, before any stock is touched.
      //
      // The stock deduction in processSaleLeg -> updateStockAndRecordMovement
      // locks each product row as it reaches it. The item loop below walks
      // the cart in the order the cashier scanned, so two terminals selling
      // the same two products in opposite order would each hold the lock the
      // other needs next and deadlock — one sale dying with ER_LOCK_DEADLOCK
      // at the till. Acquiring all of them in a single id-ordered statement
      // gives every terminal the same acquisition order, so that cycle cannot
      // form. A package line deducts its COMPONENTS, so lockCartProducts loads
      // the cart's package recipes first and locks those component rows in
      // the same sorted set.
      //
      // That lock is a lock-ordering statement, not a data fetch: the product
      // SELECT after it (which LEFT JOINs categories, and so must not carry
      // FOR UPDATE itself) still reads the columns the sale actually uses,
      // and reads them inside these locks.
      //
      // The till refuses to add an unavailable product, but a cart can
      // outlive that check — a held transaction, a queued order or a cart
      // restored from localStorage may hold a line added before the product
      // (or one of a package's components) was switched off. lockCartProducts
      // refuses those inside the row locks and before any stock moves;
      // throwing rolls the whole sale back, SI number included.
      //
      // The type hint is the preflight products.type read above (typeById,
      // the one validateSingleDocumentType uses) — NOT the client's cart,
      // which sends no type. Reusing it means finding the cart's packages
      // costs no extra round trip; lockCartProducts re-checks it against the
      // locked rows and refuses a package whose type changed in between.
      const lockedCart = await lockCartProducts(
        connection,
        items.map((it: any) => ({
          id: String(it.id),
          type: (typeById.get(it.id) as string | undefined) ?? null,
          quantity: it.quantity,
        }))
      );
      for (const [pid, row] of lockedCart.products) loyaltyByProductId.set(pid, row);
      for (const [pid, unit] of lockedCart.baseUnits) baseUnitsByProductId.set(pid, unit);

      // Resolve batch-costing settings before the loop too, so the first
      // iteration doesn't pay for it mid-flight.
      const batchCostingSettings = await getBCS();

      // Each line's net amount, rounded to the centavo so the lines add up to
      // totalDue EXACTLY. Written unrounded, MySQL rounded every line on its
      // own and the line-level reports (By Tax Type, BIR Summary, By Product)
      // drifted a centavo or two from Sales by Date and the Z-reading on any
      // discounted sale. Computed once here and reused by both sale_items and
      // pos_transaction_items so the two line tables cannot disagree either.
      const allocatedLines = allocateLineTotals(
        items.map((it: any) => ({
          price: Number(it.price),
          quantity: Number(it.quantity),
          discountPercent: Number(it.discount) || 0,
        })).map((l: any, i: number) => ({ ...l, vatExemption: exemptions[i] })),
        Number(totalDue)
      );

      // 2. Deduct batches + stock and insert sale_items (cost folded into the
      //    insert — no separate UPDATE per item).
      timer.phase('txn:itemLoop(saleLeg+FIFO+stock)');
      for (let i = 0; i < items.length; i++) {
        const item = items[i];

        // Selling-unit resolution, FIFO batch costing, the sale_items insert,
        // and the stock deduction all now live in processSaleLeg — shared
        // with /api/sales/exchanges's replacement-item sale leg. Loyalty
        // points are deliberately NOT part of that shared function (an
        // exchange's sale leg must not earn points), so they stay here.
        const legResult = await processSaleLeg(connection, {
          item: {
            ...item,
            // An unresolvable id still records the id, with a NULL name: a
            // half-known record beats a lost one.
            priceLevelName: item.priceLevelId
              ? priceLevelNameById.get(String(item.priceLevelId)) ?? null
              : null,
            lineTotal: allocatedLines[i].lineTotal,
            vatExemption: exemptions[i],
          },
          saleId,
          itemIndex: i,
          oversellBlock: batchCostingSettings.oversellBlock,
          prefetched: {
            products: loyaltyByProductId,
            baseUnits: baseUnitsByProductId,
            packageComponents: lockedCart.packageComponents,
          },
        });
        resolvedUnits[i] = { id: legResult.unitId, name: legResult.unitName, factor: legResult.factor };
        timer.count('saleLegCalls');

        // Loyalty Points Calculation — same rule as before, now read from the
        // single pre-loop fetch above instead of a round trip per line.
        const loyaltyProd = loyaltyByProductId.get(String(item.id));
        if (loyaltyProd) {
          const hasFivePercentMarkup = Math.abs((loyaltyProd.markup_percentage || 0) - 5) < 0.01;
          const earnsPointsEnabled = loyaltyProd.earns_points !== 0 && loyaltyProd.earns_points !== false;
          const isExcluded = hasFivePercentMarkup || !earnsPointsEnabled;
          if (!isExcluded) {
            eligiblePointsAmount += item.price * item.quantity;
          } else {
            console.log(`Item ${item.name} excluded from points. Markup: ${loyaltyProd.markup_percentage}, Earns: ${loyaltyProd.earns_points}`);
          }
        }
      }

      timer.phase('txn:invoice+credit');
      // 3. Insert into sales_invoices (to show up in /sales reports)
      const invoiceId = `INV-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
      
      let dueDateQuery = 'CURDATE()';
      
      if (isCharge && customer && customer.id !== 'walk-in') {
          // Fetch customer's payment terms
          const [custTermResult]: any = await connection.query(
               'SELECT payment_terms FROM customers WHERE id = ?', 
               [customer.id]
          );
          
          if (custTermResult && custTermResult.length > 0) {
              const terms = custTermResult[0].payment_terms; // e.g., '15 Days', '30 Days', 'Cash'
              
              if (terms && typeof terms === 'string') {
                  const match = terms.match(/(\d+)/);
                  if (match && match[1]) {
                      const days = parseInt(match[1]);
                      dueDateQuery = `DATE_ADD(CURDATE(), INTERVAL ${days} DAY)`;
                  }
              }
          }
      }
      
      // Fully-paid (non-charge) sales are settled at the terminal, so record the
      // full amount as paid. Charges start at 0 paid (settled later / via credit).
      const initialPaid = isCharge ? 0 : totalDue;

      const insertInvoiceSql = `
        INSERT INTO sales_invoices (
          id, reference, receipt_number, customer_id, invoice_date, due_date, total, amount_paid, payment_method,
          status, transaction_source, notes, is_training, created_at, updated_at
        ) VALUES (?, ?, ?, ?, CURDATE(), ${dueDateQuery}, ?, ?, ?, ?, 'POS', ?, ?, NOW(), NOW())
      `;
      await connection.query(insertInvoiceSql, [
        invoiceId,
        sequentialRef,
        receiptNo,
        (customer && customer.id !== 'walk-in') ? customer.id : null,
        totalDue,
        initialPaid,
        paymentMethod,
        invoiceStatus,
        notes || 'POS Sale',
        isTrainingMode
      ]);

      // A charge's due date comes from the customer's payment terms. Read back
      // what was filed rather than recomputing it, so the printed invoice
      // cannot disagree with the account. Cash sales skip the round trip.
      let dueDate: string | null = null;
      if (isCharge) {
        const [dueRows]: any = await connection.query(
          "SELECT DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date FROM sales_invoices WHERE id = ?",
          [invoiceId]
        );
        dueDate = dueRows?.[0]?.due_date ?? null;
      }

      // 3a. Auto-apply any available account credit against a new charge (utang).
      // Reduces the new invoice's outstanding balance and the customer's stored credit.
      let creditApplied = 0;
      if (isCharge && customer && customer.id !== 'walk-in') {
        const [credRows]: any = await connection.query(
          'SELECT COALESCE(credit_balance, 0) AS credit_balance FROM customers WHERE id = ? FOR UPDATE',
          [customer.id]
        );
        const available = credRows && credRows.length > 0 ? parseFloat(credRows[0].credit_balance) || 0 : 0;
        creditApplied = Math.min(available, totalDue);

        if (creditApplied > 0) {
          const creditCoversAll = creditApplied >= totalDue;
          // This branch only runs when creditApplied > 0, so anything short of the
          // full amount really is a part-settled charge, not an untouched one.
          const newStatus = creditCoversAll ? 'Paid' : 'Partially Paid';

          await connection.query(
            'UPDATE sales_invoices SET amount_paid = COALESCE(amount_paid, 0) + ?, status = ?, updated_at = NOW() WHERE id = ?',
            [creditApplied, newStatus, invoiceId]
          );
          await connection.query(
            'UPDATE sales_transactions SET status = ?, updated_at = NOW() WHERE id = ?',
            [newStatus, saleId]
          );
          await connection.query(
            'UPDATE customers SET credit_balance = COALESCE(credit_balance, 0) - ?, updated_at = NOW() WHERE id = ?',
            [creditApplied, customer.id]
          );
        }
      }

      timer.phase('txn:posTransaction');
      // 4. Insert into pos_transactions with payment details reference
      const insertPosTransSql = `
        INSERT INTO pos_transactions (
          id, sale_id, shift_id, user_id, terminal_id, transaction_type, si_number, bir_or_number,
          subtotal, tax_amount, discount_amount, total_amount, payment_method,
          payment_status, payment_details_id, payment_validated_at,
          notes, is_training, transaction_time, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, NOW(), NOW(), NOW())
      `;

      const posNotes = `Tendered: ₱${(body.amountTendered || totalDue).toFixed(2)}, Change: ₱${(body.change || 0).toFixed(2)}${notes ? ' - ' + notes : ''}`;

      await connection.query(insertPosTransSql, [
        posTransId,
        saleId,
        shiftId || null,
        userId,
        terminalId || null,
        siNumber,
        birOrNumber,
        body.subtotal || totalDue,
        body.taxAmount || 0,
        body.discountAmount || 0,
        totalDue,
        paymentMethod,
        posPaymentStatus,
        paymentDetailsId,
        posNotes,
        isTrainingMode
      ]);

      timer.phase('txn:lineItemInserts');
      // 5. Insert items into sales_invoice_items and pos_transaction_items —
      //    one multi-row INSERT per table instead of two round trips per item.
      const invoiceItemRows: any[] = [];
      const posItemRows: any[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const itemId = `${saleId}-ITEM-${i + 1}`;
        const invoiceItemId = `${invoiceId}-ITEM-${i + 1}`;
        const posItemId = `${posTransId}-DETAIL-${i + 1}`;

        // Reuse exactly what the deduction loop resolved — never a fresh lookup.
        const unit = resolvedUnits[i] ?? { id: null, name: null, factor: 1 };

        invoiceItemRows.push([
          invoiceItemId, invoiceId, item.id, item.name, item.quantity,
          exemptions[i] > 0
            ? allocatedLines[i].lineTotal / Number(item.quantity)
            : item.price * (1 - (item.discount || 0) / 100),
          unit.id, unit.name, unit.factor
        ]);

        const originalPrice = item.price;
        const discountPercent = item.discount || 0;
        // Centavo-exact and summing to totalDue — see allocatedLines above.
        const discAmount = allocatedLines[i].discountAmount;
        const lTotal = allocatedLines[i].lineTotal;

        const effectiveTaxType = resolveEffectiveTaxType(item.taxType || 'VAT', item.discountType, discountPercent, vatRegistration);

        posItemRows.push([
          posItemId, posTransId, itemId, item.id, item.name,
          item.quantity, originalPrice, discountPercent, discAmount, exemptions[i],
          item.discountType || 'percent',
          item.discountIdNumber || null,
          item.discountHolderName || null,
          effectiveTaxType,
          lTotal,
          unit.id, unit.name, unit.factor
        ]);
      }

      await connection.query(`
        INSERT INTO sales_invoice_items (
          id, sales_invoice_id, product_id, product_name, quantity, price,
          selling_unit_id, selling_unit_name, selling_unit_factor, created_at
        ) VALUES ${invoiceItemRows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())').join(', ')}
      `, invoiceItemRows.flat());

      await connection.query(`
        INSERT INTO pos_transaction_items (
          id, pos_transaction_id, sale_item_id, product_id, product_name,
          quantity, unit_price, discount_percentage, discount_amount, vat_exemption,
          discount_type, discount_id_number, discount_holder_name, tax_type, line_total,
          selling_unit_id, selling_unit_name, selling_unit_factor, created_at
        ) VALUES ${posItemRows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())').join(', ')}
      `, posItemRows.flat());

      // 6. Insert payment details
      const pointsUsedValue = paymentDetails?.pointsUsed ? parseFloat(paymentDetails.pointsUsed) : 0;
      const allPayments = body.payments ? [...body.payments] : [];

      if (allPayments.length === 0) {
          // Fallback if no payments array (e.g. 100% points or legacy)
          await connection.query(`
            INSERT INTO payment_details (
              id, transaction_id, payment_method,
              card_type, card_last_four, auth_code, gateway_reference,
              wallet_provider, wallet_reference,
              gift_check_number, gift_check_balance_before, gift_check_balance_after,
              points_used, points_remaining, points_conversion_rate,
              amount_tendered, change_given, notes, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
          `, [
            paymentDetailsId,
            posTransId,
            paymentMethod,
            paymentDetails?.cardType || null,
            paymentDetails?.cardLastFour || null,
            paymentDetails?.authCode || null,
            paymentDetails?.gatewayReference || null,
            paymentDetails?.walletProvider || null,
            paymentDetails?.walletReference || null,
            paymentDetails?.giftCheckNumber || null,
            paymentDetails?.giftCheckBalanceBefore || null,
            paymentDetails?.giftCheckBalanceAfter || null,
            paymentDetails?.pointsUsed || null,
            paymentDetails?.pointsRemaining || null,
            paymentDetails?.pointsConversionRate || null,
            amountTendered || totalDue,
            change || 0,
            paymentDetails?.notes || null
          ]);
      } else {
          for (let i = 0; i < allPayments.length; i++) {
              const p = allPayments[i];
              const detailId = i === 0 ? paymentDetailsId : `PD-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
              
              // Attach points info to the first row only
              const pUsed = i === 0 ? paymentDetails?.pointsUsed || null : null;
              const pRem = i === 0 ? paymentDetails?.pointsRemaining || null : null;
              const pRate = i === 0 ? paymentDetails?.pointsConversionRate || null : null;
              const cGiven = i === allPayments.length - 1 ? (change || 0) : 0; // change on last row

              await connection.query(`
                INSERT INTO payment_details (
                  id, transaction_id, payment_method, gateway_reference, points_used, points_remaining, points_conversion_rate, amount_tendered, change_given, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
              `, [
                detailId, posTransId, p.method, p.reference || null,
                pUsed, pRem, pRate, p.amount, cGiven
              ]);
          }
      }

      // 6.5 Record in customer_payments if customer exists
      if (customer && customer.id !== 'walk-in') {
          const insertCustomerPayment = async (method: string, amt: number, ref: string, note: string) => {
              const cPaymentId = `pay_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
              await connection.query(`
                INSERT INTO customer_payments (
                  id, customer_id, payment_type, payment_date, amount, reference, note, created_at, updated_at
                ) VALUES (?, ?, ?, CURDATE(), ?, ?, ?, NOW(), NOW())
              `, [cPaymentId, customer.id, method, amt, ref, note]);
          };

          if (allPayments.length > 0) {
               for (const p of allPayments) {
                   const isChg = typeof p.method === 'string' && p.method.toUpperCase() === 'CHARGE';
                   await insertCustomerPayment(p.method, p.amount, sequentialRef, `POS Sale - ${isChg ? 'Charged to Account' : 'Paid at POS'}`);
               }
          } else {
               await insertCustomerPayment(paymentMethod, totalDue, sequentialRef, `POS Sale - ${isCharge ? 'Charged to Account' : 'Paid at POS'}`);
          }
      }

      // 7. Loyalty Points Redemption
      if (customer && customer.id !== 'walk-in' && pointsUsedValue > 0) {
          const pointsToDeduct = pointsUsedValue;
          
          // Verify balance again & get loyalty ID
          const [custRows]: any = await connection.query(
             // FOR UPDATE: the insufficiency check below is validated against
             // this balance, so the read has to be serialised. Without it two
             // tills both read the same balance, both pass the check and both
             // deduct — reproduced on this schema: 100 points redeemed twice
             // for 80 left -60, i.e. 160 redeemed out of 100. current_points
             // is signed decimal(15,3), so nothing in the column stops it.
             'SELECT id, current_points FROM customer_loyalty WHERE customer_id = ? LIMIT 1 FOR UPDATE',
             [customer.id]
          );
          
          let loyaltyId;
          let currentPoints = 0;

          if (!custRows || custRows.length === 0) {
              loyaltyId = `LOY-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
              
              // Fetch legacy points if the loyalty record doesn't exist yet
              const [legacyRows]: any = await connection.query(
                  'SELECT loyalty_points FROM customers WHERE id = ?', [customer.id]
              );
              currentPoints = legacyRows && legacyRows.length > 0 ? parseFloat(legacyRows[0].loyalty_points) || 0 : 0;
              
              if (currentPoints < pointsToDeduct) {
                 throw new Error(`Insufficient points. Available: ${currentPoints}, Required: ${pointsToDeduct}`);
              }
              
              // Create the missing loyalty record initialized with their legacy points
              await connection.query(
                  'INSERT INTO customer_loyalty (id, customer_id, current_points, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())',
                  [loyaltyId, customer.id, currentPoints]
              );
          } else {
              loyaltyId = custRows[0].id;
              currentPoints = parseFloat(custRows[0].current_points) || 0;
              
              if (currentPoints < pointsToDeduct) {
                 throw new Error(`Insufficient points. Available: ${currentPoints}, Required: ${pointsToDeduct}`);
              }
          }
          
          // Deduct.
          //
          // The `current_points >= ?` guard is deliberate belt-and-braces on
          // top of the FOR UPDATE above: the database itself refuses to take
          // the balance negative, so a future caller that forgets to lock
          // cannot overdraw either. The column is signed decimal(15,3) and
          // carries no constraint of its own.
          const [deductResult]: any = await connection.query(
             'UPDATE customer_loyalty SET current_points = current_points - ?, updated_at = NOW() WHERE id = ? AND current_points >= ?',
             [pointsToDeduct, loyaltyId, pointsToDeduct]
          );

          // Matching no row means the balance moved under us despite the
          // lock. Fail the sale rather than discount the customer for points
          // that were never deducted.
          if (!deductResult || deductResult.affectedRows === 0) {
             throw new Error(
                `Insufficient points. The balance changed while this sale was being processed; please re-check the customer's points and try again.`
             );
          }
          
          // Log History (Redemption)
          const historyId = `PH-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
          await connection.query(
             'INSERT INTO point_history (id, customer_loyalty_id, transaction_type, points, reason, transaction_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, NOW())',
             [historyId, loyaltyId, 'redemption', pointsToDeduct, 'Point Redemption at POS', posTransId]
          );
      }

      // 8. Loyalty Points Awarding - ONLY if no points were redeemed
      let totalPointsEarned = 0;
      if (
        loyaltySettings && 
        loyaltySettings.length > 0 && 
        customer && 
        customer.id !== 'walk-in' &&
        pointsUsedValue === 0 // Skip if points were redeemed
      ) {
          // Adjust eligible amount
          const finalEligibleAmount = eligiblePointsAmount;
          
          if (finalEligibleAmount > 0) {
              const settings = loyaltySettings[0];
          // Calculate points: (Eligible Amount / Amount Threshold) * Equivalent Points
          // Defaulting to 0 if settings are missing to avoid NaN
          const threshold = parseFloat(settings.amount) || 0;
          const equivalent = parseFloat(settings.equivalent) || 0;
          
          console.log('Loyalty Debug:', { eligiblePointsAmount, threshold, equivalent, settings });

          if (threshold > 0 && equivalent > 0) {
              const pointsEarned = Math.floor(finalEligibleAmount / threshold) * equivalent;
              console.log('Points Earned Calculated:', pointsEarned, 'on basis:', finalEligibleAmount);

              if (pointsEarned > 0) {
                  totalPointsEarned = pointsEarned;
                  // Check for existing loyalty record
                  const [loyaltyRecord]: any = await connection.query(
                      'SELECT id, current_points FROM customer_loyalty WHERE customer_id = ? LIMIT 1',
                      [customer.id]
                  );

                  let loyaltyId = '';
                  let previousPoints = 0;

                  if (loyaltyRecord && loyaltyRecord.length > 0) {
                       loyaltyId = loyaltyRecord[0].id;
                       previousPoints = loyaltyRecord[0].current_points;
                       
                       // Update existing
                       await connection.query(
                           'UPDATE customer_loyalty SET current_points = current_points + ?, updated_at = NOW() WHERE id = ?',
                           [pointsEarned, loyaltyId]
                       );
                  } else {
                       // Create new
                       loyaltyId = `LOY-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
                       await connection.query(
                           'INSERT INTO customer_loyalty (id, customer_id, current_points, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())',
                           [loyaltyId, customer.id, pointsEarned]
                       );
                  }

                  // Record history
                  const historyId = `PH-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
                  await connection.query(`
                      INSERT INTO point_history (
                          id, customer_loyalty_id, transaction_type, points, 
                          reason, transaction_reference, created_at
                      ) VALUES (?, ?, 'purchase', ?, ?, ?, NOW())
                  `, [
                      historyId,
                      loyaltyId,
                      pointsEarned,
                      `Earned from Sale ${saleId}`,
                      saleId
                  ]);
                  
                  // Log debug
                  console.log(`Awarded ${pointsEarned} points to customer ${customer.id} for sale ${saleId}`);
              }
          }
      }
  }

      // 8. Log successful payment
      await connection.query(`
        INSERT INTO payment_audit_log (
          id, transaction_id, payment_method, action, status, amount, 
          details, user_id, created_at
        ) VALUES (?, ?, ?, 'processed', 'success', ?, ?, ?, NOW())
      `, [
        `PAL-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        posTransId,
        paymentMethod,
        totalDue,
        JSON.stringify({ saleId, invoiceId, paymentDetailsId }),
        userId
      ]);

      // Fetch the auto-generated order number
      timer.phase('txn:finalize(payments+loyalty+orderNo)');
      const [orderResult]: any = await connection.query('SELECT order_number FROM pos_transactions WHERE id = ?', [posTransId]);
      const orderNumber = orderResult[0]?.order_number;

      let pointsRemaining = 0;
      if (customer && customer.id !== 'walk-in') {
        const [updatedLoyalty]: any = await connection.query(
          'SELECT current_points FROM customer_loyalty WHERE customer_id = ? LIMIT 1',
          [customer.id]
        );
        pointsRemaining = updatedLoyalty && updatedLoyalty.length > 0 ? updatedLoyalty[0].current_points : 0;
      }

      timer.done({ items: items.length, outcome: 'ok' });
      sold = {
        saleId,
        description: `${isTrainingMode ? 'Training sale' : `Sale ${birOrNumber ? birOrNumber : `SI ${siNumber}`}`}: ${Number(totalDue).toFixed(2)} (${paymentMethod})`,
      };

      return NextResponse.json({
        success: true,
        data: { saleId, posTransId, invoiceId, paymentDetailsId, orderNumber, siNumber, birOrNumber, pointsEarned: totalPointsEarned, pointsRemaining, creditApplied, dueDate },
        message: 'Transaction saved successfully'
      });
    });
    const filed = sold as { saleId: string; description: string } | null;
    if (filed) {
      void writeAudit({
        action: 'SALE', module: 'POS', actorId: body.userId, referenceId: filed.saleId,
        description: filed.description,
      });
    }
    return response;

  } catch (error: any) {
    // Emitted here too so a sale that fails slowly is still measurable. Timing
    // for a successful sale is reported from inside the transaction, just
    // before the response is built; that figure therefore excludes the COMMIT
    // itself, which on a cloud database is one more round trip.
    timer.done({ outcome: 'error' });
    console.error('Error during checkout:', error);

    // Log failed payment attempt. A credit-limit refusal is logged too: the
    // attempt genuinely happened and a supervisor may be asked to approve it,
    // so it belongs in the audit trail rather than being swallowed.
    try {
      const { query } = await import('@/lib/mysql');
      await query(`
        INSERT INTO payment_audit_log (
          id, transaction_id, payment_method, action, status, amount, 
          error_message, user_id, created_at
        ) VALUES (?, ?, ?, 'processed', 'failed', ?, ?, ?, NOW())
      `, [
        `PAL-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
        'unknown',
        'unknown',
        0,
        error.message,
        'unknown'
      ]);
    } catch (logError) {
      console.error('Failed to log payment error:', logError);
    }
    
    // A credit-limit refusal is a business rule, not a server fault: answer
    // 403 with a machine-readable code so the till can offer the supervisor
    // override instead of showing a generic "checkout failed".
    if (error?.creditLimitExceeded) {
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          code: 'CREDIT_LIMIT_EXCEEDED',
          creditLimit: error.creditLimit,
          canOverride: true,
        },
        { status: 403 }
      );
    }

    if (error?.productUnavailable) {
      return NextResponse.json(
        { success: false, error: error.message, code: 'PRODUCT_UNAVAILABLE' },
        { status: 409 }
      );
    }

    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
