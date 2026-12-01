import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * Index sale_item_package_components by component product.
 *
 * Migration 160 created the table with only idx_sale_item. The stock-planning
 * and movement reports look component consumption up the other way round —
 * "how much of THIS product left inside packages" — which without an index is
 * a full scan of every package line ever sold. Migration 160 has already run
 * on live databases, so the index lands here rather than in its CREATE TABLE.
 *
 * Idempotent: checks INFORMATION_SCHEMA before creating or dropping.
 */

const TABLE = 'sale_item_package_components';
const INDEX = 'idx_component';

async function hasIndex(): Promise<boolean> {
  const rows: any = await query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
      LIMIT 1`,
    [TABLE, INDEX],
  );
  return Boolean(rows[0]);
}

const migration: Migration = {
  name: '161_package_component_index',
  timestamp: '2026-12-01_18-00-00',

  async up(): Promise<void> {
    if (await hasIndex()) {
      console.log(`⏭️  ${TABLE} already has ${INDEX}, skipping`);
      return;
    }
    await query(`ALTER TABLE ${TABLE} ADD KEY ${INDEX} (component_product_id)`);
    console.log(`✅ ${TABLE}: added ${INDEX}`);
  },

  async down(): Promise<void> {
    if (await hasIndex()) {
      await query(`ALTER TABLE ${TABLE} DROP INDEX ${INDEX}`);
    }
    console.log(`✅ ${TABLE}: dropped ${INDEX}`);
  },
};

registerMigration(migration);
