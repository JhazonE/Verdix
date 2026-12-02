import assert from 'node:assert/strict';
import { query } from '../../lib/mysql';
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
  // Proven against a recording fake connection, NOT the live DB. A real run has
  // to INSERT stock_movements rows, and other test files bulk-delete from that
  // table by LIKE 'TEST-PKG...%' (range scans that take gap locks) while the
  // runner executes async tests concurrently: even a short, rolled-back
  // transaction here deadlocked them. The fake takes no locks at all, and the
  // property under test (which statements the function does or does not issue)
  // is exactly what it records.
  const makeFake = (startStock: number) => {
    const sqls: string[] = [];
    let stock = startStock;
    const connection: any = {
      async query(sql: string, params: any[] = []) {
        sqls.push(sql);
        if (/SELECT name, stock FROM products/.test(sql)) return [[{ name: 'Fake', stock }], undefined];
        if (/UPDATE products SET stock/.test(sql)) { stock = Number(params[0]); return [{ affectedRows: 1 }, undefined]; }
        if (/SELECT cost, price FROM products/.test(sql)) return [[{ cost: 3, price: 10 }], undefined];
        return [[], undefined];
      },
    };
    const count = (re: RegExp) => sqls.filter((q) => re.test(q)).length;
    return { connection, count, stock: () => stock };
  };
  const BATCHES = /inventory_batches/;
  const MOVEMENT = /INSERT INTO stock_movements/;
  const SHELVES = /product_shelves/;

  // Baseline: without the option an adjustment +N DOES create a batch.
  {
    const f = makeFake(10);
    await updateStockAndRecordMovement('P', 4, 'adjustment', 'T', 'adjustment', 'default', f.connection);
    assert.equal(f.count(/INSERT INTO inventory_batches/), 1, 'default +N still auto-creates a batch');
    assert.equal(f.count(MOVEMENT), 1);
    assert.equal(f.stock(), 14);
  }
  // Baseline: a default -N still goes through the FIFO batch deduction.
  {
    const f = makeFake(10);
    await updateStockAndRecordMovement('P', -3, 'adjustment', 'T', 'adjustment', 'default', f.connection);
    assert.ok(f.count(BATCHES) > 0, 'default -N still syncs batches');
  }

  // skipBatchSync +N: stock, movement and shelf sync happen; no batch statement at all.
  {
    const f = makeFake(14);
    const mv = await updateStockAndRecordMovement(
      'P', 5, 'adjustment', 'T', 'adjustment', 'skip +', f.connection, null, null, { skipBatchSync: true },
    );
    assert.equal(f.count(BATCHES), 0, 'skipBatchSync +N touches inventory_batches not at all');
    assert.equal(f.count(/UPDATE products SET stock/), 1, 'the product stock is still written');
    assert.equal(f.stock(), 19);
    assert.equal(f.count(MOVEMENT), 1, 'the movement row is still written, once');
    assert.ok(f.count(SHELVES) > 0, 'shelf sync still runs');
    assert.equal(mv.productId, 'P');
    assert.equal(mv.quantityChange, 5);
    assert.equal(mv.previousStock, 14);
    assert.equal(mv.newStock, 19);
  }
  // skipBatchSync -N: no FIFO deduction.
  {
    const f = makeFake(19);
    const mv = await updateStockAndRecordMovement(
      'P', -6, 'adjustment', 'T', 'adjustment', 'skip -', f.connection, null, null, { skipBatchSync: true },
    );
    assert.equal(f.count(BATCHES), 0, 'skipBatchSync -N consumes no batch');
    assert.equal(f.stock(), 13);
    assert.equal(f.count(MOVEMENT), 1);
    assert.equal(mv.quantityChange, -6);
    assert.equal(mv.previousStock, 19);
    assert.equal(mv.newStock, 13);
  }
  // The option applies to every batch-syncing movement type, not just 'adjustment'.
  for (const t of ['transfer', 'return'] as const) {
    const f = makeFake(5);
    await updateStockAndRecordMovement('P', 2, t, 'T', t, 'x', f.connection, null, null, { skipBatchSync: true });
    assert.equal(f.count(BATCHES), 0, `skipBatchSync skips the ${t} batch sync too`);
  }

  console.log('✓ package-assembly-schema');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
