import { query } from './mysql';
import { COUNTER_FIELDS, formatReference, nextPurchaseOrderNumber, parseReference } from './reference-format';

const PO = COUNTER_FIELDS.purchaseOrder.prefix;

async function getCounter(column: string): Promise<number | null> {
  const rows: any = await query(`SELECT ${column} AS value FROM transaction_references WHERE id = 1`);
  return parseReference('', rows[0]?.value);
}

async function getPurchaseOrderNumbers(): Promise<{ latest: number; taken: Set<number> }> {
  const rows: any = await query(
    `SELECT reference_number AS ref FROM purchase_orders
     WHERE reference_number REGEXP '^PO-[0-9]{1,12}$'
     ORDER BY created_at DESC, id DESC`
  );
  const numbers: number[] = rows.map((row: any) => parseReference(PO, row.ref) ?? 0);
  return { latest: numbers[0] ?? 0, taken: new Set(numbers) };
}

/** A suggestion for the PO form, not a reservation; the user may overwrite it. */
export async function getNextPurchaseOrderReference(): Promise<string> {
  const [{ latest, taken }, counter] = await Promise.all([
    getPurchaseOrderNumbers(),
    getCounter(COUNTER_FIELDS.purchaseOrder.column),
  ]);
  return formatReference(PO, nextPurchaseOrderNumber(latest, counter ?? 0, taken));
}

/** Highest number already issued in a counter series; 0 when there is none. */
export async function getHighestIssued(field: 'salesOrder' | 'salesInvoice'): Promise<number> {
  const { prefix } = COUNTER_FIELDS[field];
  const table = field === 'salesOrder' ? 'sales_orders' : 'sales_invoices';
  const rows: any = await query(
    `SELECT MAX(CAST(SUBSTRING(reference, ?) AS UNSIGNED)) AS n FROM ${table} WHERE reference REGEXP ?`,
    [prefix.length + 1, `^${prefix}[0-9]{1,12}$`]
  );
  return Number(rows[0]?.n ?? 0);
}

export async function getLatestPurchaseOrderNumber(): Promise<number> {
  return (await getPurchaseOrderNumbers()).latest;
}

/** Same rule as nextPaymentReference (lib/payment-reference.ts). */
export async function getHighestPaymentNumber(): Promise<number> {
  const rows: any = await query(
    "SELECT MAX(CAST(reference AS UNSIGNED)) AS n FROM customer_payments WHERE reference REGEXP '^[0-9]+$'"
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Next `ADJ-YYYYMMDD-NNN` (or `TRF-`). The counter restarts each day.
 *
 * Looks in both tables: a transfer raised from the bulk screen lands in
 * inventory_transfers, an add/remove in stock_adjustments, and the two should
 * not hand out the same number on the same day.
 */
export async function getNextAdjustmentReference(prefix: 'ADJ' | 'TRF' = 'ADJ'): Promise<string> {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('');
  const like = `${prefix}-${stamp}-%`;

  const [adjRows, trRows]: any = await Promise.all([
    query(
      `SELECT reference_no AS ref FROM stock_adjustments
       WHERE reference_no LIKE ? ORDER BY reference_no DESC LIMIT 1`,
      [like]
    ),
    query(
      `SELECT reference AS ref FROM inventory_transfers
       WHERE reference LIKE ? ORDER BY reference DESC LIMIT 1`,
      [like]
    ),
  ]);

  const highest = [adjRows?.[0]?.ref, trRows?.[0]?.ref]
    .filter(Boolean)
    .map((ref: string) => parseInt(String(ref).split('-').pop() || '0', 10))
    .filter((n: number) => Number.isFinite(n))
    .reduce((max: number, n: number) => Math.max(max, n), 0);

  return `${prefix}-${stamp}-${String(highest + 1).padStart(3, '0')}`;
}

async function getLastText(sql: string): Promise<string | null> {
  const rows: any = await query(sql);
  return rows[0]?.ref || null;
}

/** What each transaction will actually be numbered next, and what it used last. */
export async function getReferenceOverview() {
  const { salesOrder: so, salesInvoice: inv } = COUNTER_FIELDS;
  const [soCounter, invCounter, nextPo, nextAdj, lastSo, lastInv, lastPo, lastPayment, lastAdj, lastSupplier] =
    await Promise.all([
      getCounter(so.column),
      getCounter(inv.column),
      getNextPurchaseOrderReference(),
      getNextAdjustmentReference(),
      getHighestIssued('salesOrder'),
      getHighestIssued('salesInvoice'),
      getLatestPurchaseOrderNumber(),
      getHighestPaymentNumber(),
      getLastText(
        `SELECT reference_no AS ref FROM stock_adjustments
         WHERE reference_no IS NOT NULL AND reference_no <> '' ORDER BY created_at DESC LIMIT 1`
      ),
      getLastText(
        `SELECT reference AS ref FROM supplier_payments
         WHERE reference IS NOT NULL AND reference <> '' ORDER BY created_at DESC LIMIT 1`
      ),
    ]);

  const last = (prefix: string, n: number) => (n > 0 ? formatReference(prefix, n) : null);

  return {
    next: {
      salesOrder: soCounter === null ? '' : formatReference(so.prefix, soCounter + 1),
      salesInvoice: invCounter === null ? '' : formatReference(inv.prefix, invCounter + 1),
      purchaseOrder: nextPo,
      customerPayment: formatReference('', lastPayment + 1),
      stockAdjustment: nextAdj,
    },
    last: {
      salesOrder: last(so.prefix, lastSo),
      salesInvoice: last(inv.prefix, lastInv),
      purchaseOrder: last(PO, lastPo),
      customerPayment: last('', lastPayment),
      stockAdjustment: lastAdj,
      paymentToSupplier: lastSupplier,
    },
  };
}
