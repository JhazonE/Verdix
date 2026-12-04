import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';
import { SUPPLIER_FIELDS } from '../../lib/supplier-footer';

/** The software supplier's accreditation details printed at the foot of slips. */

async function hasColumn(column: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_settings' AND COLUMN_NAME = ?`,
    [column],
  );
  return Boolean(rows[0]);
}

const migration: Migration = {
  name: '165_add_supplier_accreditation_footer',
  timestamp: '2026-12-03_16-00-00',

  async up(): Promise<void> {
    for (const field of SUPPLIER_FIELDS) {
      if (!(await hasColumn(field.column))) {
        await query(`ALTER TABLE pos_settings ADD COLUMN ${field.column} ${field.type} NULL`);
        console.log(`✅ pos_settings: added ${field.column}`);
      }
    }
  },

  async down(): Promise<void> {
    for (const field of SUPPLIER_FIELDS) {
      if (await hasColumn(field.column)) {
        await query(`ALTER TABLE pos_settings DROP COLUMN ${field.column}`);
      }
    }
    console.log('✅ dropped supplier accreditation columns');
  },
};

registerMigration(migration);
