import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * POS Setup → General → Cash Count & Readings.
 *
 * - `enable_shift_settlement` DEFAULT 1: the settlement panel stays visible
 *   during cash count until someone turns it off.
 * - `reading_save_only` DEFAULT 0: readings keep their preview and print until
 *   someone turns it on.
 */
const COLUMNS = [
  { name: 'enable_shift_settlement', type: 'TINYINT(1) NOT NULL DEFAULT 1' },
  { name: 'reading_save_only', type: 'TINYINT(1) NOT NULL DEFAULT 0' },
];

async function hasColumn(column: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_settings' AND COLUMN_NAME = ?`,
    [column],
  );
  return Array.isArray(rows) && rows.length > 0;
}

const migration: Migration = {
  name: '174_add_cash_count_reading_toggles',
  timestamp: '2026-12-28_09-00-00',

  async up(): Promise<void> {
    for (const col of COLUMNS) {
      // GET /api/pos-settings also adds missing columns at runtime.
      if (await hasColumn(col.name)) continue;
      await query(`ALTER TABLE pos_settings ADD COLUMN ${col.name} ${col.type}`);
      console.log(`✅ pos_settings.${col.name} added`);
    }
  },

  async down(): Promise<void> {
    for (const col of COLUMNS) {
      if (await hasColumn(col.name)) await query(`ALTER TABLE pos_settings DROP COLUMN ${col.name}`);
    }
  },
};

registerMigration(migration);
