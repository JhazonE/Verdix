import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * `pos_settings.large_invoice_margin_left` / `large_invoice_margin_right` — the
 * page margins, in inches, the Large Invoice is printed with. NULL means "the
 * paper's default" (0.75in each side on continuous stock, 0.25in on Letter), so
 * existing installs print exactly as before until someone sets them.
 */
const COLUMNS = ['large_invoice_margin_left', 'large_invoice_margin_right'];

async function hasColumn(name: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_settings' AND COLUMN_NAME = ?`,
    [name],
  );
  return Array.isArray(rows) && rows.length > 0;
}

const migration: Migration = {
  name: '170_add_large_invoice_margins',
  timestamp: '2026-12-09_14-00-00',

  async up(): Promise<void> {
    // GET /api/pos-settings also adds missing columns at runtime.
    for (const name of COLUMNS) {
      if (await hasColumn(name)) continue;
      await query(`ALTER TABLE pos_settings ADD COLUMN ${name} DECIMAL(4,2) NULL`);
      console.log(`✅ pos_settings.${name} added (NULL = paper default)`);
    }
  },

  async down(): Promise<void> {
    for (const name of COLUMNS) {
      if (await hasColumn(name)) await query(`ALTER TABLE pos_settings DROP COLUMN ${name}`);
    }
  },
};

registerMigration(migration);
