/**
 * A POS void after a PARTIAL return of a part-wrapped package line.
 *
 * The void walks every sale_items row of the sale, return rows included, and
 * restores each from its snapshot (ratio 1). Sold (positive) lines must go
 * before return (negative) lines, so the return's negative own row takes back
 * wrapped stock the sale's restore has already put back. After every step the
 * package's products.stock must equal Σ inventory_batches.quantity_remaining.
 *
 * The void route commits through its own transaction, so this replays its
 * items query (checked to carry the ORDER BY) and its restore loop on a
 * rolled-back transaction. Ids use the TEST-PKG-VAR- prefix.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withTransaction } from '../../lib/mysql';
import { processSaleLeg } from '../../lib/pos/process-sale-leg';
import { processReturnLeg } from '../../lib/pos/process-return-leg';
import { restorePackageComponents } from '../../lib/package-components-db';
import { assemblePackage } from '../../lib/package-assembly';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;

(async () => {
  const voidSrc = fs.readFileSync(path.join(process.cwd(), 'app/api/pos/void-transaction/route.ts'), 'utf8');
  assert.ok(/FROM sale_items WHERE sale_id = \?[\s\S]{0,400}ORDER BY quantity DESC, created_at, id/.test(voidSrc),
    'the POS void processes sold lines before return lines');
  const invSrc = fs.readFileSync(path.join(process.cwd(), 'app/api/sales/invoices/[id]/void/route.ts'), 'utf8');
  assert.ok(invSrc.includes('ORDER BY si.quantity DESC, si.created_at, si.id'),
    'the invoice void walks package lines in the same order');

  await withTransaction(async (connection) => {
    const insProduct = (id: string, type: string, stock: number, cost: number | null) =>
      connection.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, earns_points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 50, ?, 'Piece', 1, NOW(), NOW())`,
        [id, id, `SKU-${id}`, stock, cost, type],
      );
    const insUnit = (id: string, productId: string) =>
      connection.query(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
         VALUES (?, ?, 'Piece', 1, NULL, 1, 1, NOW(), NOW())`,
        [id, productId],
      );
    const insBatch = (id: string, productId: string, qty: number, unitCost: number) =>
      connection.query(
        `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, created_at, updated_at)
         VALUES (?, ?, CURDATE(), ?, ?, ?, 1, 'purchase', NOW(), NOW())`,
        [id, productId, qty, qty, unitCost],
      );
    const insRecipe = (id: string, compId: string, unitId: string, qty: number) =>
      connection.query(
        `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
         VALUES (?, 'TEST-PKG-VAR-W', ?, ?, ?, 0)`,
        [id, compId, unitId, qty],
      );
    const stockOf = async (id: string) => {
      const [rows]: any = await connection.query('SELECT stock FROM products WHERE id = ?', [id]);
      return Number(rows[0].stock);
    };
    const batchSum = async (id: string) => {
      const [rows]: any = await connection.query(
        'SELECT COALESCE(SUM(quantity_remaining), 0) AS s FROM inventory_batches WHERE product_id = ?', [id],
      );
      return Number(rows[0].s);
    };
    const check = async (step: string, w: number, a: number, b: number) => {
      assert.ok(near(await stockOf('TEST-PKG-VAR-W'), w), `${step}: package stock ${w}, got ${await stockOf('TEST-PKG-VAR-W')}`);
      assert.ok(near(await batchSum('TEST-PKG-VAR-W'), w),
        `${step}: package batches hold ${w}, got ${await batchSum('TEST-PKG-VAR-W')}`);
      assert.ok(near(await stockOf('TEST-PKG-VAR-A'), a), `${step}: A stock ${a}, got ${await stockOf('TEST-PKG-VAR-A')}`);
      assert.ok(near(await stockOf('TEST-PKG-VAR-B'), b), `${step}: B stock ${b}, got ${await stockOf('TEST-PKG-VAR-B')}`);
    };

    // Package W = A ×1 (₱10) + B ×2 (₱3).
    await insProduct('TEST-PKG-VAR-W', 'package', 0, null);
    await insUnit('TEST-PKG-VAR-U-W', 'TEST-PKG-VAR-W');
    await insProduct('TEST-PKG-VAR-A', 'standard', 10, 10);
    await insUnit('TEST-PKG-VAR-U-A', 'TEST-PKG-VAR-A');
    await insBatch('TEST-PKG-VAR-BATCH-A', 'TEST-PKG-VAR-A', 10, 10);
    await insProduct('TEST-PKG-VAR-B', 'standard', 20, 3);
    await insUnit('TEST-PKG-VAR-U-B', 'TEST-PKG-VAR-B');
    await insBatch('TEST-PKG-VAR-BATCH-B', 'TEST-PKG-VAR-B', 20, 3);
    await insRecipe('TEST-PKG-VAR-R1', 'TEST-PKG-VAR-A', 'TEST-PKG-VAR-U-A', 1);
    await insRecipe('TEST-PKG-VAR-R2', 'TEST-PKG-VAR-B', 'TEST-PKG-VAR-U-B', 2);

    // 1. Assemble 2.
    await assemblePackage(connection as any, { packageId: 'TEST-PKG-VAR-W', quantity: 2, userId: 'test' });
    await check('assemble 2', 2, 8, 16);

    // 2. Sell 3: 2 wrapped + 1 counter-assembled.
    const saleId = 'TEST-PKG-VAR-SALE';
    await connection.query(
      `INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES (?, 150, NOW(), NOW())`, [saleId],
    );
    await processSaleLeg(connection, {
      item: { id: 'TEST-PKG-VAR-W', name: 'W', quantity: 3, price: 50 },
      saleId, itemIndex: 0, oversellBlock: true,
    });
    await check('sell 3', 0, 7, 14);

    // 3. Return 1: the wrapped part goes back first.
    await processReturnLeg(connection, {
      saleId,
      item: { productId: 'TEST-PKG-VAR-W', productName: 'W', quantity: 1, price: 50 },
      posTransId: 'TEST-PKG-VAR-RTN',
      itemIndex: 0,
    });
    await check('return 1', 1, 7, 14);

    // 4. Void: the route's items query and restore loop, in its order.
    const [items]: any = await connection.query(
      `SELECT id, product_id, product_name, quantity
         FROM sale_items WHERE sale_id = ?
        ORDER BY quantity DESC, created_at, id`,
      [saleId],
    );
    assert.equal(items.length, 2, 'the sale line and its return line');
    assert.ok(Number(items[0].quantity) > 0, 'the sold line is restored first');
    for (const item of items) {
      const restored = await restorePackageComponents(connection, {
        originalSaleItemId: item.id, ratio: 1, movementType: 'adjustment',
        referenceId: saleId, note: 'test void',
      });
      assert.equal(restored, true, 'both lines carry package snapshots');
      // Invariant holds after each line, not just at the end.
      assert.ok(near(await stockOf('TEST-PKG-VAR-W'), await batchSum('TEST-PKG-VAR-W')),
        'package stock == Σ batches mid-void');
    }
    await check('void', 2, 8, 16);

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-void-after-return: a void after a partial return keeps wrapped stock == batches');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
