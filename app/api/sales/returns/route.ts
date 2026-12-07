import { terminalBirFields } from '@/lib/terminal-bir';
import { actorFrom, writeAudit } from '@/lib/audit-log';
import { NextRequest, NextResponse } from 'next/server';
import { query, withTransaction, getNextMCNumber } from '@/lib/mysql';
import { saveEJournalFiles } from '@/lib/ejournal/ejournal-writer';
import { processReturnLeg } from '@/lib/pos/process-return-leg';
import { vatOfLines } from '@/lib/tax-utils';
import { ensureReturnApproverColumns, resolveReturnApprover, writeReturnApprover } from '@/lib/return-approver';
import { refundsInOrder } from '@/lib/pos/refund-amount';
import { REFUND_ROWS_SQL, toRefundRows } from '@/lib/pos/refund-rows';
import { toCents } from '@/lib/line-allocation';
import { applyReturnToChargeInvoice } from '@/lib/pos/return-charge-credit';
import { ensurePaymentAllocationsTable } from '@/lib/invoice-payment-db';
import { ensureCustomerCreditColumn } from '@/lib/ensure-customer-credit';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      saleId,
      items, // Array of { productId, productName, quantity, price }
      terminalId,
      userId,
      // The shift this return belongs to. Without it the pos_transactions row
      // is written with shift_id NULL, and every shift-scoped report — the
      // X-reading above all, which is GROUP BY pt.shift_id — silently drops
      // the return into a NULL group belonging to no shift.
      shiftId,
      reason,
      totalAmount
    } = body;

    if (!saleId || !items || items.length === 0) {
      return NextResponse.json({ success: false, error: 'Sale ID and items are required' }, { status: 400 });
    }

    // Before the transaction: adding a missing column commits implicitly.
    const canRecordApprover = await ensureReturnApproverColumns();
    // Same reason: a return on a charge sale is applied to its invoice and may
    // add account credit, and both tables are created lazily (DDL).
    await ensurePaymentAllocationsTable();
    await ensureCustomerCreditColumn();

    const result = await withTransaction(async (connection) => {
      // Serialise returns against this sale: the refund below is computed from
      // what is already returned, so two tills returning from the same sale at
      // once must not both see the same "left to return".
      const [saleRows]: any = await connection.query(
        'SELECT id FROM sales_transactions WHERE id = ? FOR UPDATE',
        [saleId]
      );
      if (!saleRows || saleRows.length === 0) {
        throw Object.assign(new Error('Sale not found'), { status: 404 });
      }

      // What each line gives back is what it CHARGED, net of earlier returns —
      // never the client's price, which is the shelf price before the line's
      // discount. See lib/pos/refund-amount.ts.
      const [saleItemRows]: any = await connection.query(REFUND_ROWS_SQL, [saleId]);
      const refunds = refundsInOrder(
        toRefundRows(saleItemRows),
        items.map((it: any) => ({
          productId: String(it.productId),
          sellingUnitId: it.sellingUnitId ?? null,
          quantity: Number(it.quantity),
        }))
      );
      const refundError = refunds.find(r => r.error);
      if (refundError) {
        throw Object.assign(new Error(refundError.error), { status: 400 });
      }
      const refundedCents = refunds.reduce((a, r) => a + toCents(r.amount), 0);
      const refundedTotal = refundedCents / 100;

      // Find a valid user ID if none provided (last resort to avoid FK error)
      let finalUserId = userId;
      if (!finalUserId) {
        const [userResult]: any = await connection.query('SELECT uid FROM users LIMIT 1');
        finalUserId = userResult?.[0]?.uid || 'system'; // 'system' might still fail if not in users
      }

      const posTransId = `RTN-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;

      // Allocate the Merchandise Credit number on THIS connection so it rolls
      // back with the transaction — a gap here would not match the paper slips.
      const mcNumber = await getNextMCNumber(connection);

      // 1. Insert into pos_transactions
      // If the caller did not supply a shift, fall back to the terminal's
      // currently-open shift rather than writing NULL: a NULL shift_id makes
      // the return invisible to every shift-scoped report.
      let finalShiftId = shiftId || null;
      if (!finalShiftId && terminalId) {
        const [openShift]: any = await connection.query(
          "SELECT id FROM shifts WHERE terminal_id = ? AND status = 'active' ORDER BY start_time DESC LIMIT 1",
          [terminalId]
        );
        finalShiftId = openShift?.[0]?.id || null;
      }

      const insertPosTransSql = `
        INSERT INTO pos_transactions (
          id, sale_id, shift_id, user_id, terminal_id, transaction_type, mc_number,
          subtotal, tax_amount, discount_amount, total_amount, payment_method,
          payment_status, notes, transaction_time, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'return', ?, ?, 0, 0, ?, 'Return', 'completed', ?, NOW(), NOW(), NOW())
      `;

      await connection.query(insertPosTransSql, [
        posTransId,
        saleId,
        finalShiftId,
        finalUserId,
        terminalId || null,
        mcNumber,
        -refundedTotal, // Negative since it's a return/outflow of money from business
        -refundedTotal,
        reason || 'Merchandise Credit'
      ]);

      const insertItemSql = `
        INSERT INTO pos_transaction_items (
          id, pos_transaction_id, sale_item_id, product_id, product_name,
          quantity, unit_price, line_total,
          selling_unit_id, selling_unit_name, selling_unit_factor, tax_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
      `;

      const writtenLines: { lineTotal: number; taxType: string }[] = [];
      for (let i = 0; i < items.length; i++) {
        const posItemId = `${posTransId}-DETAIL-${i + 1}`;
        const returnedQty = Number(items[i].quantity);
        const refund = refunds[i];
        // Per-unit refund price, so every price-based reader of these rows
        // (unit_price, sale_items.price) agrees with line_total.
        const item = {
          ...items[i],
          price: refund.amount / returnedQty,
          sellingUnitId: refund.basis?.unitId ?? items[i].sellingUnitId ?? null,
          lineTotal: -refund.amount,
        };

        // processReturnLeg resolves the selling unit, inserts the sale_items
        // row, and restores stock. It does not touch pos_transaction_items —
        // that row stays here because its shape differs between the return
        // and exchange callers.
        const { saleItemId, unitId, unitName, factor, taxType } = await processReturnLeg(connection, {
          saleId,
          item,
          posTransId,
          itemIndex: i,
        });


        // Create pos_transaction_item entry referencing the sale_item
        await connection.query(insertItemSql, [
          posItemId,
          posTransId,
          saleItemId, // Reference the sale_item processReturnLeg just created
          item.productId,
          item.productName,
          -returnedQty, // Negative quantity
          item.price,
          -refund.amount,
          unitId,
          unitName,
          factor,
          taxType
        ]);
        writtenLines.push({ lineTotal: -refund.amount, taxType });
      }

      // The row was inserted with tax_amount 0 because each line's tax type is
      // only known once processReturnLeg has resolved it. Left at 0, every
      // report that sums pt.total_amount and pt.tax_amount (Sales by Date,
      // Sales Transactions, the e-journal) netted the returned amount out of
      // revenue but not its VAT, overstating VAT for the period.
      await connection.query(
        'UPDATE pos_transactions SET tax_amount = ? WHERE id = ?',
        [vatOfLines(writtenLines), posTransId]
      );

      // Who authorised it (the POS return-authorization prompt), for the
      // Merchandise Credit report's "Override By".
      if (canRecordApprover) {
        await writeReturnApprover(connection, posTransId, await resolveReturnApprover(connection, body));
      }

      // A return on a CHARGE sale takes the refunded amount off what the
      // customer owes (lib/pos/return-charge-credit.ts). No-op for any sale
      // paid at the counter.
      await applyReturnToChargeInvoice(connection, { saleId, refundedTotal, mcNumber });

      // 3. Update original sale status if needed (Optional: could mark as 'Returned' or keep it as 'Paid' but has return links)
      // For now, let's keep it simple and just record the return transaction.
      // The returns page looks for transaction_type = 'return'.

      // DATE_FORMAT, not DATE(): mysql2 turns a DATE into a JS Date, and
      // String() of that ("Fri Nov 27 2026 00:00:00 GMT+0800") is not a date
      // MySQL accepts — the e-journal save after every return failed on it.
      const [meta]: any = await connection.query(
        `SELECT DATE_FORMAT(transaction_time, '%Y-%m-%d') AS d, terminal_id AS t FROM pos_transactions WHERE id = ? LIMIT 1`,
        [posTransId]
      );
      const d = meta?.[0]?.d ? String(meta[0].d) : null;
      const t = meta?.[0]?.t ?? 'all';

      return {
        posTransId, mcNumber, d, t, refundedTotal,
        lines: refunds.map((r, i) => ({ productId: items[i].productId, quantity: Number(items[i].quantity), amount: r.amount })),
      };
    });

    await writeAudit({
      action: 'RETURN', module: 'POS', actorId: actorFrom(request, userId), referenceId: saleId,
      description: `Return ${result.mcNumber} of ${Number(result.refundedTotal).toFixed(2)}${reason ? `: ${reason}` : ''}`,
    });

    if (result.d) {
      saveEJournalFiles(result.d, result.t).catch((e) => console.error('e-journal auto-save failed:', e));
    }

    return NextResponse.json({
      success: true,
      // totalAmount/lines are what was ACTUALLY refunded; the credit slip
      // prints these, not the client's own estimate.
      data: {
        posTransId: result.posTransId, mcNumber: result.mcNumber, totalAmount: result.refundedTotal, lines: result.lines,
        terminal: await terminalBirFields(terminalId),
      },
      message: 'Return processed successfully'
    });

  } catch (error: any) {
    console.error('Error processing return:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to process return' },
      { status: error?.status || 500 }
    );
  }
}
