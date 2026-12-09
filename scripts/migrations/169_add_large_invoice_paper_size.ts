import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * `pos_settings.large_invoice_paper_size` — the paper the Large Invoice prints
 * on: 'continuous' (9.5 × 5.5in pinfeed) or 'letter' (8.5 × 11in). DEFAULT
 * 'continuous': existing installs keep printing on the form they always did.
 */
async function hasColumn(): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_settings' AND COLUMN_NAME = 'large_invoice_paper_size'`,
  );
  return Array.isArray(rows) && rows.length > 0;
}

const migration: Migration = {
  name: '169_add_large_invoice_paper_size',
  timestamp: '2026-12-09_10-00-00',

  async up(): Promise<void> {
    // GET /api/pos-settings also adds missing columns at runtime.
    if (await hasColumn()) return;
    await query("ALTER TABLE pos_settings ADD COLUMN large_invoice_paper_size VARCHAR(20) NOT NULL DEFAULT 'continuous'");
    console.log("✅ pos_settings.large_invoice_paper_size added (default 'continuous')");
  },

  async down(): Promise<void> {
    if (await hasColumn()) await query('ALTER TABLE pos_settings DROP COLUMN large_invoice_paper_size');
  },
};

registerMigration(migration);
