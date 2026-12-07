import { planAllocations } from '@/lib/payment-allocation';
import { nextPaymentReference } from '@/lib/payment-reference';
import { RETURN_CREDIT_PAYMENT_TYPE } from '@/lib/void-refund';
import { isRefundableToAccount, type VoidRefundInvoice } from '@/lib/pos/void-customer-refund';

/**
 * A Merchandise Credit return on a CHARGE sale reduces what the customer owes.
 *
 * Checkout books a charge sale as an unpaid invoice (amount_paid 0, status
 * Pending). The return wrote its negative sale_items and pos_transactions rows
 * but never touched that invoice, so the customer kept owing the full amount
 * for goods they had handed back — Customer Balances, Outstanding Invoices, the
 * customer detail and the SOA all still showed it.
 *
 * The refund is applied the way a payment on account is, so every reader
 * already understands it:
 *   - a customer_payments row (payment_type 'Merchandise Credit') — a real
 *     payment type, so the SOA credits it;
 *   - a payment_allocations row against the invoice and a higher amount_paid /
 *     status, capped at what the invoice still owes;
 *   - whatever the invoice cannot absorb (it was already settled) becomes
 *     account credit, like an overpayment and like a void refund.
 *
 * Only a POS CHARGE sale to a real customer is touched; a sale paid at the
 * counter was settled there and the slip is the whole remedy (see
 * lib/pos/void-customer-refund.ts for the same rule on voids).
 *
 * The caller must have run ensurePaymentAllocationsTable() and
 * ensureCustomerCreditColumn() BEFORE opening its transaction (both are DDL).
 */
export interface ReturnCreditResult {
  /** Taken off the invoice's balance. */
  appliedToInvoice: number;
  /** Left over, added to the customer's account credit. */
  addedToCredit: number;
  invoiceId: string | null;
}

const NONE: ReturnCreditResult = { appliedToInvoice: 0, addedToCredit: 0, invoiceId: null };

export async function applyReturnToChargeInvoice(
  connection: any,
  opts: { saleId: string; refundedTotal: number; mcNumber: string | null },
): Promise<ReturnCreditResult> {
  const refund = Math.round(Number(opts.refundedTotal) * 100) / 100;
  if (!Number.isFinite(refund) || refund <= 0) return NONE;

  const [saleRows]: any = await connection.query(
    'SELECT reference FROM sales_transactions WHERE id = ? LIMIT 1',
    [opts.saleId],
  );
  const reference = saleRows?.[0]?.reference;
  if (!reference) return NONE;

  const [invRows]: any = await connection.query(
    `SELECT id, status, customer_id, reference, total, amount_paid, payment_method, transaction_source
       FROM sales_invoices
      WHERE reference = ? AND transaction_source = 'POS' LIMIT 1 FOR UPDATE`,
    [reference],
  );
  const invoice: (VoidRefundInvoice & { status: string }) | undefined = invRows?.[0];
  if (!invoice || !isRefundableToAccount(invoice)) return NONE;
  // A cancelled invoice owes nothing and takes no credit; the void already
  // dealt with the customer.
  if (['voided', 'void', 'cancelled'].includes(String(invoice.status).toLowerCase())) return NONE;

  const customerId = invoice.customer_id as string;
  await connection.query('SELECT id FROM customers WHERE id = ? FOR UPDATE', [customerId]);

  const plan = planAllocations(
    refund,
    [{ invoiceId: invoice.id, amountAllocated: refund }],
    new Map([[invoice.id, {
      invoiceId: invoice.id,
      total: Number(invoice.total),
      amountPaid: Number(invoice.amount_paid || 0),
    }]]),
  );
  const applied = plan.applied[0];

  const paymentId = `pay_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  const invoiceLabel = invoice.reference || invoice.id;
  const mc = opts.mcNumber ? `${opts.mcNumber} ` : '';
  await nextPaymentReference(connection, null, async (ref) => {
    await connection.query(
      `INSERT INTO customer_payments (
          id, customer_id, payment_type, payment_date, amount, reference, note, created_at, updated_at
       ) VALUES (?, ?, ?, NOW(), ?, ?, ?, NOW(), NOW())`,
      [paymentId, customerId, RETURN_CREDIT_PAYMENT_TYPE, refund, ref,
        `Merchandise Credit ${mc}applied to Invoice #${invoiceLabel}`],
    );
  });

  if (applied) {
    await connection.query(
      'UPDATE sales_invoices SET amount_paid = ?, status = ?, updated_at = NOW() WHERE id = ?',
      [applied.newAmountPaid, applied.newStatus, invoice.id],
    );
    await connection.query(
      'INSERT INTO payment_allocations (id, payment_id, invoice_id, amount_allocated) VALUES (?, ?, ?, ?)',
      [`pa_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`, paymentId, invoice.id, applied.appliedAmount],
    );
  }

  if (plan.unallocated > 0) {
    await connection.query(
      'UPDATE customers SET credit_balance = COALESCE(credit_balance, 0) + ?, updated_at = NOW() WHERE id = ?',
      [plan.unallocated, customerId],
    );
  }

  return { appliedToInvoice: applied?.appliedAmount ?? 0, addedToCredit: plan.unallocated, invoiceId: invoice.id };
}
