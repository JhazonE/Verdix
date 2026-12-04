import { query } from '@/lib/mysql';
import { BUYER_COLUMNS } from '@/lib/buyer-schema';

let ensured = false;

/**
 * Adds the invoice-buyer columns (migration 164) where an install has not run
 * the migration yet. Cached per process so INFORMATION_SCHEMA is read once.
 * Call outside a transaction: ALTER TABLE commits implicitly.
 */
export async function ensureBuyerColumns(): Promise<void> {
  if (ensured) return;
  try {
    const rows = (await query(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('customers', 'sales_transactions')`
    )) as any[];
    const existing = new Set(rows.map((r) => `${r.t}.${r.c}`.toLowerCase()));
    for (const column of BUYER_COLUMNS) {
      if (!existing.has(`${column.table}.${column.name}`)) {
        await query(`ALTER TABLE ${column.table} ADD COLUMN ${column.name} ${column.type} NULL`);
        console.log(`✅ Added ${column.name} column to ${column.table}`);
      }
    }
    ensured = true;
  } catch (error) {
    console.error('Error ensuring invoice buyer columns:', error);
  }
}
