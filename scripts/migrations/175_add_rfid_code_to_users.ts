import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * `users.rfid_code` — the RFID card a user taps to authorize a protected POS
 * action. NULL = no card; UNIQUE so a card identifies exactly one user.
 */
async function hasColumn(): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'rfid_code'`,
  );
  return Array.isArray(rows) && rows.length > 0;
}

const migration: Migration = {
  name: '175_add_rfid_code_to_users',
  timestamp: '2026-12-29_09-00-00',

  async up(): Promise<void> {
    // The users API also adds the column at runtime.
    if (await hasColumn()) return;
    await query(
      `ALTER TABLE users
         ADD COLUMN rfid_code VARCHAR(100) NULL,
         ADD UNIQUE KEY uniq_users_rfid_code (rfid_code)`,
    );
    console.log('✅ users.rfid_code added');
  },

  async down(): Promise<void> {
    if (await hasColumn()) await query('ALTER TABLE users DROP COLUMN rfid_code');
  },
};

registerMigration(migration);
