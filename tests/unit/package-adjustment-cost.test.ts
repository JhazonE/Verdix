/**
 * A positive stock adjustment or stock-count increase on a PACKAGE created a
 * batch costed at products.cost — NULL for a package by design, so 0, which
 * deductFromBatches reads as "cost unknown". Those batches are now seeded from
 * the live component cost sum (Σ component cost × recipe quantity × unit
 * factor) when the caller typed no cost; a typed cost wins; an unknown
 * component cost gives no override.
 *
 * The helper and the real updateStockAndRecordMovement run inside a
 * rolled-back transaction; each call site is checked to use the helper.
 * Ids use the TEST-PKG-ADJC- prefix.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withTransaction } from '../../lib/mysql';
import { updateStockAndRecordMovement } from '../../lib/stock-movements';
import { packageUnitCostOverride, packageIncreaseUnitCost } from '../../lib/package-components-db';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;

(async () => {
  for (const rel of [
    'app/(app)/inventory/history/actions.ts',
    'app/api/stock-adjustments/route.ts',
    'app/api/inventory/adjust/bulk/route.ts',
    'src/core/inventory/application/CompleteStockCountUseCase.ts',
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    assert.ok(src.includes('packageIncreaseUnitCost('), `${rel} seeds a package increase's batch cost`);
  }

  await withTransaction(async (connection) => {
    const insProduct = (id: string, type: string, stock: number, cost: number | null) =>
      connection.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, earns_points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 10, ?, 'Piece', 1, NOW(), NOW())`,
        [id, id, `SKU-${id}`, stock, cost, type],
      );
    const insUnit = (id: string, productId: string, factor: number, isBase: number) =>
      connection.query(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, 1, ?, NOW(), NOW())`,
        [id, productId, `U${factor}`, factor, isBase],
      );
    const insRecipe = (id: string, pkgId: string, compId: string, unitId: string, qty: number) =>
      connection.query(
        `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [id, pkgId, compId, unitId, qty],
      );

    // Package P = A ×2 (₱3, base) + B ×1 of a ×6 unit (₱0.50 per piece) = 6 + 3 = ₱9.
    await insProduct('TEST-PKG-ADJC-A', 'standard', 50, 3);
    await insUnit('TEST-PKG-ADJC-UA', 'TEST-PKG-ADJC-A', 1, 1);
    await insProduct('TEST-PKG-ADJC-B', 'standard', 50, 0.5);
    await insUnit('TEST-PKG-ADJC-UB6', 'TEST-PKG-ADJC-B', 6, 0);
    await insProduct('TEST-PKG-ADJC-P', 'package', 0, null);
    await insUnit('TEST-PKG-ADJC-UP', 'TEST-PKG-ADJC-P', 1, 1);
    await insRecipe('TEST-PKG-ADJC-R1', 'TEST-PKG-ADJC-P', 'TEST-PKG-ADJC-A', 'TEST-PKG-ADJC-UA', 2);
    await insRecipe('TEST-PKG-ADJC-R2', 'TEST-PKG-ADJC-P', 'TEST-PKG-ADJC-B', 'TEST-PKG-ADJC-UB6', 1);

    assert.ok(near(await packageUnitCostOverride('TEST-PKG-ADJC-P', connection), 9), 'component sum = 9');

    const pkg = { id: 'TEST-PKG-ADJC-P', type: 'package' };
    // No typed cost, positive: the component sum.
    assert.ok(near(await packageIncreaseUnitCost(pkg, 4, null, connection), 9));
    // A typed cost wins (0 included: it is a real cost).
    assert.equal(await packageIncreaseUnitCost(pkg, 4, 12, connection), 12);
    assert.equal(await packageIncreaseUnitCost(pkg, 4, 0, connection), 0);
    // A decrease never creates a batch: nothing to seed.
    assert.equal(await packageIncreaseUnitCost(pkg, -1, null, connection), null);
    // A non-package passes the typed value through without any query (no conn needed).
    assert.equal(await packageIncreaseUnitCost({ id: 'x', type: 'standard' }, 4, null, null as any), null);
    assert.equal(await packageIncreaseUnitCost({ id: 'x', type: 'standard' }, 4, 7, null as any), 7);

    // The real write: +4 creates a batch at ₱9, not 0.
    const cost = await packageIncreaseUnitCost(pkg, 4, null, connection);
    await updateStockAndRecordMovement(
      'TEST-PKG-ADJC-P', 4, 'adjustment', 'TEST-PKG-ADJC-ADJ1', 'adjustment', 'test', connection as any,
      null, cost,
    );
    const [batches]: any = await connection.query(
      `SELECT quantity_remaining, unit_cost FROM inventory_batches WHERE product_id = 'TEST-PKG-ADJC-P'`,
    );
    assert.equal(batches.length, 1, 'one batch created');
    assert.ok(near(batches[0].quantity_remaining, 4));
    assert.ok(near(batches[0].unit_cost, 9), `batch costed at the component sum, got ${batches[0].unit_cost}`);

    // An unknown component cost: no override.
    await connection.query(`UPDATE products SET cost = NULL WHERE id = 'TEST-PKG-ADJC-B'`);
    assert.equal(await packageUnitCostOverride('TEST-PKG-ADJC-P', connection), null, 'unknown component -> null');
    assert.equal(await packageIncreaseUnitCost(pkg, 4, null, connection), null, 'and no override');

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-adjustment-cost: package increases are batched at the component cost sum');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
