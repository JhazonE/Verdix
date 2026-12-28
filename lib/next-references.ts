import type { PoolConnection } from 'mysql2/promise';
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

const ISSUED_IN = {
  salesOrder: { table: 'sales_orders', numberColumn: 'reference' },
  salesInvoice: { table: 'sales_invoices', numberColumn: 'reference' },
  paymentToSupplier: { table: 'supplier_payments', numberColumn: 'payment_number' },
} as const;

/** Highest number already issued in a counter series; 0 when there is none. */
export async function getHighestIssued(field: keyof typeof ISSUED_IN): Promise<number> {
  const { prefix } = COUNTER_FIELDS[field];
  const { table, numberColumn } = ISSUED_IN[field];
  const rows: any = await query(
    `SELECT MAX(CAST(SUBSTRING(${numberColumn}, ?) AS UNSIGNED)) AS n FROM ${table} WHERE ${numberColumn} REGEXP ?`,
    [prefix.length + 1, `^${prefix}[0-9]{1,12}$`]
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Allocates the next supplier payment number on the caller's transaction, so a
 * failed payment releases it. Call it FIRST in the transaction: the row lock
 * makes concurrent payments wait, and the MAX below must read after the wait.
 *
 * The MAX covers a counter reset from Data Management while payments remain,
 * which would otherwise hit the unique index and block every payment.
 */
export async function allocateSupplierPaymentNumber(connection: PoolConnection): Promise<string> {
  const { column, prefix } = COUNTER_FIELDS.paymentToSupplier;
  const [counterRows]: any = await connection.query(
    `SELECT ${column} AS value FROM transaction_references WHERE id = 1 FOR UPDATE`
  );
  const [usedRows]: any = await connection.query(
    'SELECT MAX(CAST(SUBSTRING(payment_number, 4) AS UNSIGNED)) AS n FROM supplier_payments'
  );
  const next = Math.max(parseReference('', counterRows[0]?.value) ?? 0, Number(usedRows[0]?.n ?? 0)) + 1;
  await connection.query(`UPDATE transaction_references SET ${column} = ? WHERE id = 1`, [String(next)]);
  return formatReference(prefix, next);
}

/** What allocateSupplierPaymentNumber would give now; a preview, not a reservation. */
export async function getNextSupplierPaymentNumber(): Promise<string> {
  const { column, prefix } = COUNTER_FIELDS.paymentToSupplier;
  const [counter, highest] = await Promise.all([getCounter(column), getHighestIssued('paymentToSupplier')]);
  return formatReference(prefix, Math.max(counter ?? 0, highest) + 1);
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
  const { salesOrder: so, salesInvoice: inv, paymentToSupplier: sp } = COUNTER_FIELDS;
  const [soCounter, invCounter, nextPo, nextAdj, lastSo, lastInv, lastPo, lastPayment, lastAdj, nextSp, lastSp] =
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
      getNextSupplierPaymentNumber(),
      getHighestIssued('paymentToSupplier'),
    ]);

  const last = (prefix: string, n: number) => (n > 0 ? formatReference(prefix, n) : null);

  return {
    next: {
      salesOrder: soCounter === null ? '' : formatReference(so.prefix, soCounter + 1),
      salesInvoice: invCounter === null ? '' : formatReference(inv.prefix, invCounter + 1),
      purchaseOrder: nextPo,
      customerPayment: formatReference('', lastPayment + 1),
      stockAdjustment: nextAdj,
      paymentToSupplier: nextSp,
    },
    last: {
      salesOrder: last(so.prefix, lastSo),
      salesInvoice: last(inv.prefix, lastInv),
      purchaseOrder: last(PO, lastPo),
      customerPayment: last('', lastPayment),
      stockAdjustment: lastAdj,
      paymentToSupplier: last(sp.prefix, lastSp),
    },
  };
}
