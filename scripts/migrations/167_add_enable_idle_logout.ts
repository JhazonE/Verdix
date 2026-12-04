import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * `pos_settings.enable_idle_logout` — the store-wide switch for the back-office
 * idle sign-out (POS Setup → Security). DEFAULT 1: existing installs keep the
 * timeout until someone turns it off.
 */
async function hasColumn(): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_settings' AND COLUMN_NAME = 'enable_idle_logout'`,
  );
  return Array.isArray(rows) && rows.length > 0;
}

const migration: Migration = {
  name: '167_add_enable_idle_logout',
  timestamp: '2026-12-04_09-00-00',

  async up(): Promise<void> {
    // GET /api/pos-settings also adds missing columns at runtime.
    if (await hasColumn()) return;
    await query('ALTER TABLE pos_settings ADD COLUMN enable_idle_logout TINYINT(1) NOT NULL DEFAULT 1');
    console.log('✅ pos_settings.enable_idle_logout added (default 1 = idle sign-out on)');
  },

  async down(): Promise<void> {
    if (await hasColumn()) await query('ALTER TABLE pos_settings DROP COLUMN enable_idle_logout');
  },
};

registerMigration(migration);
