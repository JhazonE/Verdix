/**
 * Pure rules for the numbers shown in Settings > Next Reference Numbers.
 *
 * The transaction_references counters hold the LAST number issued —
 * getNextReference increments, then reads — so the next number is counter + 1.
 */
export const COUNTER_FIELDS = {
  salesOrder: { column: 'sales_order', prefix: 'SO-' },
  salesInvoice: { column: 'sales_invoice', prefix: 'INV-' },
  purchaseOrder: { column: 'purchase_order', prefix: 'PO-' },
  paymentToSupplier: { column: 'payment_to_supplier', prefix: 'SP-' },
} as const;

export type CounterField = keyof typeof COUNTER_FIELDS;

/** Must match the padding used where each transaction is saved. */
export function formatReference(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(6, '0')}`;
}

/** 'INV-001031' or '1031' -> 1031; null when it is not this series' format. */
export function parseReference(prefix: string, value: unknown): number | null {
  const text = String(value ?? '').trim().toUpperCase();
  const digits = text.startsWith(prefix) ? text.slice(prefix.length) : text;
  return /^\d{1,12}$/.test(digits) ? Number(digits) : null;
}

/**
 * PO numbers continue from the latest PO. The counter only matters when it was
 * set ahead of that from Settings. Numbers already taken are skipped: POs used
 * to get random numbers, so the series can run into an old one.
 */
export function nextPurchaseOrderNumber(latest: number, counter: number, taken: Set<number>): number {
  let next = Math.max(latest, counter) + 1;
  while (taken.has(next)) next++;
  return next;
}
