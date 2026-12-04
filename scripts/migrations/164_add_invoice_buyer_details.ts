import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';
import { BUYER_COLUMNS } from '../../lib/buyer-schema';

/**
 * A sales invoice carries the buyer's name, address, TIN and business style.
 * Customers gain the last two; each sale keeps its own snapshot so a reprint
 * shows what was issued even after the customer record changes.
 */

async function hasColumn(table: string, column: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  );
  return Boolean(rows[0]);
}

const migration: Migration = {
  name: '164_add_invoice_buyer_details',
  timestamp: '2026-12-03_14-00-00',

  async up(): Promise<void> {
    for (const column of BUYER_COLUMNS) {
      if (!(await hasColumn(column.table, column.name))) {
        await query(`ALTER TABLE ${column.table} ADD COLUMN ${column.name} ${column.type} NULL`);
        console.log(`✅ ${column.table}: added ${column.name}`);
      }
    }
  },

  async down(): Promise<void> {
    for (const column of BUYER_COLUMNS) {
      if (await hasColumn(column.table, column.name)) {
        await query(`ALTER TABLE ${column.table} DROP COLUMN ${column.name}`);
      }
    }
    console.log('✅ dropped invoice buyer columns');
  },
};

registerMigration(migration);
