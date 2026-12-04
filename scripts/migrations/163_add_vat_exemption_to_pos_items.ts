import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * Senior Citizen, PWD and Solo Parent sales are VAT-exempt: the VAT comes out
 * of the shelf price before the statutory discount is applied (lib/line-money.ts).
 * BIR reports the removed VAT and the discount in separate columns, so the line
 * needs both:
 *
 *     quantity × unit_price − vat_exemption − discount_amount = line_total
 *
 * Lines filed before this carry 0, which is true of them: no VAT was removed.
 * They are not recomputed — a filed sale keeps what the customer paid.
 */

async function hasColumn(): Promise<boolean> {
  const rows: any = await query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pos_transaction_items' AND COLUMN_NAME = 'vat_exemption'`,
  );
  return Boolean(rows[0]);
}

const migration: Migration = {
  name: '163_add_vat_exemption_to_pos_items',
  timestamp: '2026-12-03_10-00-00',

  async up(): Promise<void> {
    if (!(await hasColumn())) {
      await query(
        `ALTER TABLE pos_transaction_items ADD COLUMN vat_exemption DECIMAL(10,2) NOT NULL DEFAULT 0 AFTER discount_amount`,
      );
      console.log('✅ pos_transaction_items: added vat_exemption');
    } else {
      console.log('⏭️  pos_transaction_items already has vat_exemption');
    }
  },

  async down(): Promise<void> {
    if (await hasColumn()) {
      await query(`ALTER TABLE pos_transaction_items DROP COLUMN vat_exemption`);
    }
    console.log('✅ pos_transaction_items: dropped vat_exemption');
  },
};

registerMigration(migration);
