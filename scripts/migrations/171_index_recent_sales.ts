import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * Indexes behind the POS transaction lists (Recent Sales, Void, Merchandise
 * Credit), all served by GET /api/pos/recent-sales.
 *
 * The list is newest-first by created_at, which had no index: every open read
 * and sorted the whole sales history to show 20 rows. status and customer_id
 * are in it so a search that matches little can walk the index alone. The other two serve the
 * per-sale lookups SALE_DOCUMENT_SELECT makes by reference alone, which the
 * (transaction_source, reference) index from migration 156 cannot answer.
 */
const INDEXES = [
  { table: 'sales_transactions', name: 'idx_sales_transactions_recent', columns: 'created_at, id, status, customer_id' },
  { table: 'sales_invoices', name: 'idx_sales_invoices_reference', columns: 'reference' },
  { table: 'point_history', name: 'idx_point_history_transaction_reference', columns: 'transaction_reference' },
];

async function hasIndex(table: string, name: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
      LIMIT 1`,
    [table, name],
  );
  return Boolean(rows[0]);
}

const migration: Migration = {
  name: '171_index_recent_sales',
  timestamp: '2026-12-28_10-00-00',

  async up(): Promise<void> {
    for (const { table, name, columns } of INDEXES) {
      if (await hasIndex(table, name)) continue;
      await query(`CREATE INDEX ${name} ON ${table} (${columns})`);
      console.log(`✅ ${table}: added ${name}`);
    }
  },

  async down(): Promise<void> {
    for (const { table, name } of INDEXES) {
      if (await hasIndex(table, name)) await query(`DROP INDEX ${name} ON ${table}`);
    }
  },
};

registerMigration(migration);
