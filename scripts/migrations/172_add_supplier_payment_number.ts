import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * Gives every supplier payment its own number (SP-001001). `reference` stays
 * what it was: the check number or bank reference the user types, which is
 * optional and may repeat.
 *
 * Existing payments are numbered oldest first, from the payment_to_supplier
 * counter, which nothing used before.
 */
async function hasColumn(): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'supplier_payments' AND COLUMN_NAME = 'payment_number'
      LIMIT 1`,
  );
  return Boolean(rows[0]);
}

const migration: Migration = {
  name: '172_add_supplier_payment_number',
  timestamp: '2026-12-28_14-00-00',

  async up(): Promise<void> {
    if (!(await hasColumn())) {
      await query(
        `ALTER TABLE supplier_payments
           ADD COLUMN payment_number VARCHAR(50) NULL AFTER id,
           ADD UNIQUE KEY uniq_supplier_payments_number (payment_number)`,
      );
    }

    // Safe to re-run after a partial failure: numbering resumes past the
    // highest number already given.
    const [counter]: any = await query(
      'SELECT CAST(payment_to_supplier AS UNSIGNED) AS n FROM transaction_references WHERE id = 1',
    );
    const [used]: any = await query(
      'SELECT MAX(CAST(SUBSTRING(payment_number, 4) AS UNSIGNED)) AS n FROM supplier_payments',
    );
    let last = Math.max(Number(counter?.n ?? 0), Number(used?.n ?? 0));

    const payments: any = await query(
      'SELECT id FROM supplier_payments WHERE payment_number IS NULL ORDER BY created_at, id',
    );
    for (const { id } of payments) {
      last++;
      await query('UPDATE supplier_payments SET payment_number = ? WHERE id = ?', [
        `SP-${String(last).padStart(6, '0')}`,
        id,
      ]);
    }
    await query('UPDATE transaction_references SET payment_to_supplier = ? WHERE id = 1', [String(last)]);
    console.log(`✅ supplier_payments: added payment_number, numbered ${payments.length} existing payment(s)`);
  },

  async down(): Promise<void> {
    if (await hasColumn()) await query('ALTER TABLE supplier_payments DROP COLUMN payment_number');
  },
};

registerMigration(migration);
