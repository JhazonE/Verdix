import { query } from '@/lib/mysql';

let ready: Promise<void> | null = null;

/**
 * Adds users.rfid_code (migration 175) where an install has not run the
 * migration yet. Call outside a transaction: ALTER TABLE commits implicitly.
 */
export function ensureUserRfidColumn(): Promise<void> {
  ready ??= addColumn().catch((error) => {
    ready = null;
    throw error;
  });
  return ready;
}

async function addColumn(): Promise<void> {
  const rows = (await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'rfid_code'`,
  )) as any[];
  if (rows.length > 0) return;
  try {
    await query(
      `ALTER TABLE users
         ADD COLUMN rfid_code VARCHAR(100) NULL,
         ADD UNIQUE KEY uniq_users_rfid_code (rfid_code)`,
    );
  } catch (error: any) {
    // Another terminal added it first.
    if (error?.code !== 'ER_DUP_FIELDNAME') throw error;
  }
}
