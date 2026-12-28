import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * A sales order's stock leaves at DELIVERY but its invoice is written later, so
 * the FIFO cost has to be kept on the order line in between. Invoicing copies
 * both columns to sales_invoice_items (same definitions as migration 123).
 *
 * Existing lines stay NULL: what they cost at delivery was never recorded, and
 * reports keep using products.cost for them.
 */
async function hasColumn(column: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sales_order_items' AND COLUMN_NAME = ?
      LIMIT 1`,
    [column],
  );
  return Boolean(rows[0]);
}

const COLUMNS: [string, string][] = [
  ['cost_at_sale', "DECIMAL(14,4) DEFAULT NULL COMMENT 'Weighted avg cost from batch sources'"],
  ['batch_source', "JSON DEFAULT NULL COMMENT 'Array of batch splits'"],
];

const migration: Migration = {
  name: '173_add_cost_at_sale_to_order_items',
  timestamp: '2026-12-28_18-00-00',

  async up(): Promise<void> {
    for (const [name, definition] of COLUMNS) {
      if (!(await hasColumn(name))) await query(`ALTER TABLE sales_order_items ADD COLUMN ${name} ${definition}`);
    }
    console.log('✅ sales_order_items: added cost_at_sale and batch_source');
  },

  async down(): Promise<void> {
    for (const [name] of COLUMNS) {
      if (await hasColumn(name)) await query(`ALTER TABLE sales_order_items DROP COLUMN ${name}`);
    }
  },
};

registerMigration(migration);
