/**
 * Shipping on a back-office sales invoice is an ITEM LINE, not a header field.
 *
 * The invoice form still has a Shipping input, but when the invoice is saved
 * the amount becomes one line of the "Shipping Fee" service product, and
 * `sales_invoices.shipping` stays 0. That way every report that sums invoice
 * lines (Sales by Product and its export) sees the fee the same way Sales
 * Transactions sees the invoice total, with no report-side special case.
 * Migration 168 converted the invoices written before this.
 *
 * The line is not VATable, as the header field never was: the invoice total
 * is the same either way. Sales ORDERS keep their shipping field; it becomes a
 * line when the order is invoiced.
 *
 * The product is a 'service', so invoicing and voiding never touch its stock.
 * It is created on first use (INSERT IGNORE), which also restores it after a
 * factory reset or if someone deletes it.
 */
export const SHIPPING_PRODUCT_ID = 'shipping-fee';
export const SHIPPING_PRODUCT_NAME = 'Shipping Fee';

type Exec = { query: (sql: string, params?: any[]) => Promise<any> };

/** Make sure the Shipping Fee service product exists. Idempotent. */
export async function ensureShippingProduct(db: Exec): Promise<void> {
  await db.query(
    `INSERT IGNORE INTO products (id, name, price, cost, stock, type, created_at, updated_at)
     VALUES (?, ?, 0, 0, 0, 'service', NOW(), NOW())`,
    [SHIPPING_PRODUCT_ID, SHIPPING_PRODUCT_NAME],
  );
}

/** The amount to bill as a shipping line, or 0 when there is none. */
export function shippingAmount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}
