import assert from 'node:assert/strict';
import { query, withTransaction } from '../../lib/mysql';
import { updateStockAndRecordMovement } from '../../lib/stock-movements';

// Migration 162: the two assembly-log tables, and the skipBatchSync option that
// lets assembly manage inventory_batches itself.
(async () => {
  const cols = async (table: string) => {
    const rows: any = await query(
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table],
    );
    return new Map<string, { type: string; nullable: string }>(
      rows.map((r: any) => [r.name, { type: String(r.type).toLowerCase(), nullable: r.nullable }]),
    );
  };

  const logs = await cols('package_assembly_logs');
  assert.ok(logs.size > 0, 'package_assembly_logs exists');
  assert.equal(logs.get('id')?.type, 'varchar(64)');
  assert.equal(logs.get('package_product_id')?.type, 'varchar(50)');
  assert.equal(logs.get('direction')?.type, "enum('assemble','disassemble')");
  assert.equal(logs.get('quantity')?.type, 'decimal(12,4)');
  assert.equal(logs.get('unit_cost')?.type, 'decimal(14,4)');
  assert.equal(logs.get('unit_cost')?.nullable, 'YES', 'unknown cost is NULL, never 0');
  assert.equal(logs.get('batch_id')?.type, 'varchar(64)');
  assert.equal(logs.get('batch_id')?.nullable, 'YES');
  assert.equal(logs.get('notes')?.nullable, 'YES');
  assert.equal(logs.get('created_by')?.nullable, 'YES');
  assert.ok(logs.has('created_at'));

  const comps = await cols('package_assembly_log_components');
  assert.ok(comps.size > 0, 'package_assembly_log_components exists');
  assert.equal(comps.get('id')?.type, 'varchar(64)');
  assert.equal(comps.get('log_id')?.type, 'varchar(64)');
  assert.equal(comps.get('component_product_id')?.type, 'varchar(50)');
  assert.ok(comps.has('component_name'));
  assert.equal(comps.get('quantity_base')?.type, 'decimal(12,4)');
  assert.equal(comps.get('cost')?.type, 'decimal(14,4)');
  assert.equal(comps.get('cost')?.nullable, 'YES');

  const idx: any = await query(
    `SELECT TABLE_NAME AS t, INDEX_NAME AS i, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS c
       FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('package_assembly_logs','package_assembly_log_components')
      GROUP BY TABLE_NAME, INDEX_NAME`,
  );
  const has = (t: string, c: string) => idx.some((r: any) => r.t === t && r.c === c);
  assert.ok(has('package_assembly_logs', 'package_product_id,created_at'));
  assert.ok(has('package_assembly_log_components', 'log_id'));

  const fks: any = await query(
    `SELECT k.TABLE_NAME AS t, k.COLUMN_NAME AS c, k.REFERENCED_TABLE_NAME AS rt, r.DELETE_RULE AS dr
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k
       JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
      WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL
        AND k.TABLE_NAME IN ('package_assembly_logs','package_assembly_log_components')`,
  );
  assert.equal(fks.length, 1, 'only log_id carries a foreign key');
  assert.equal(fks[0].c, 'log_id');
  assert.equal(fks[0].rt, 'package_assembly_logs');
  assert.equal(fks[0].dr, 'CASCADE');

  // ─── skipBatchSync ─────────────────────────────────────────────────────
  class Rollback extends Error {}
  await withTransaction(async (connection) => {
    await connection.query(
      `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, created_at, updated_at)
       VALUES ('TEST-SBS-1', 'Skip Batch Sync', 'SKU-TEST-SBS-1', 10, 3, 10, 'standard', 'Piece', NOW(), NOW())`,
    );
    const batchCount = async (): Promise<number> => {
      const [rows]: any = await connection.query(
        `SELECT COUNT(*) AS n FROM inventory_batches WHERE product_id = 'TEST-SBS-1'`,
      );
      return Number(rows[0].n);
    };
    const remaining = async (): Promise<number> => {
      const [rows]: any = await connection.query(
        `SELECT COALESCE(SUM(quantity_remaining), 0) AS q FROM inventory_batches WHERE product_id = 'TEST-SBS-1'`,
      );
      return Number(rows[0].q);
    };
    const stock = async (): Promise<number> => {
      const [rows]: any = await connection.query(`SELECT stock FROM products WHERE id = 'TEST-SBS-1'`);
      return Number(rows[0].stock);
    };

    // Baseline: without the option an adjustment +N DOES create a batch.
    await updateStockAndRecordMovement('TEST-SBS-1', 4, 'adjustment', 'T', 'adjustment', 'default', connection);
    assert.equal(await batchCount(), 1, 'default behaviour still auto-creates a batch');
    assert.equal(await stock(), 14);

    // skipBatchSync +N: stock and movement written, no new batch.
    const before = await batchCount();
    const inc = await updateStockAndRecordMovement(
      'TEST-SBS-1', 5, 'adjustment', 'T', 'adjustment', 'skip +', connection, null, null, { skipBatchSync: true },
    );
    assert.equal(await batchCount(), before, 'skipBatchSync +N creates NO inventory_batches row');
    assert.equal(await stock(), 19, 'the product stock is still written');
    assert.equal(Number((inc as any).newStock ?? (inc as any).new_stock ?? 19), 19);

    // skipBatchSync -N: no batch consumed.
    const remBefore = await remaining();
    await updateStockAndRecordMovement(
      'TEST-SBS-1', -6, 'adjustment', 'T', 'adjustment', 'skip -', connection, null, null, { skipBatchSync: true },
    );
    assert.equal(await remaining(), remBefore, 'skipBatchSync -N consumes no batch quantity');
    assert.equal(await stock(), 13);

    const [mv]: any = await connection.query(
      `SELECT COUNT(*) AS n FROM stock_movements WHERE product_id = 'TEST-SBS-1'`,
    );
    assert.equal(Number(mv[0].n), 3, 'every call still records a movement');

    throw new Rollback();
  }).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });

  console.log('✓ package-assembly-schema');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
