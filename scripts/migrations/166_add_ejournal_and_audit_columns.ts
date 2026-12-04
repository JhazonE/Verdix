import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';
import { ensureAuditSchema } from '../../lib/audit-log';
import { ensureXReadingSnapshotColumn } from '../../lib/ensure-x-reading-snapshot';

/** X-reading snapshots for the e-journal, and source / old-new values on the audit trail. */

const migration: Migration = {
  name: '166_add_ejournal_and_audit_columns',
  timestamp: '2026-12-03_20-00-00',

  async up(): Promise<void> {
    await ensureXReadingSnapshotColumn();
    await ensureAuditSchema();
    console.log('✅ x_readings.reading_data, user_activity_logs.source/changes');
  },

  async down(): Promise<void> {
    for (const [table, column] of [
      ['x_readings', 'reading_data'],
      ['user_activity_logs', 'source'],
      ['user_activity_logs', 'changes'],
    ]) {
      const rows: any = await query(
        `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [table, column],
      );
      if (rows.length) await query(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
  },
};

registerMigration(migration);
