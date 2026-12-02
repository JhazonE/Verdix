/**
 * The Inventory and Stock on Hand & Valuation reports valued stock as
 * `p.stock × COALESCE(p.cost, 0)` and listed only `type = 'standard'`. A
 * package's products.cost is NULL by design, so assembling baskets moved value
 * out of the components and into nothing. lib/inventory-value.ts now values a
 * package from its batches and lists packages holding wrapped stock.
 *
 * The routes read through the pool (query()), which cannot see a rolled-back
 * transaction, so the SQL fragments both routes use are exercised directly on
 * the transaction's connection, and the routes are checked to use them.
 * Ids use the TEST-PKG-IV- prefix.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withTransaction } from '../../lib/mysql';
import { stockCostValueExpr, valuedProductCondition } from '../../lib/inventory-value';

const near = (a: unknown, b: number) => Math.abs(Number(a) - b) < 1e-6;

(async () => {
  for (const rel of ['app/api/reports/inventory/route.ts', 'app/api/reports/cost-vs-retail/route.ts']) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    assert.ok(src.includes('stockCostValueExpr('), `${rel} values stock through stockCostValueExpr`);
    assert.ok(src.includes('valuedProductCondition('), `${rel} lists products through valuedProductCondition`);
    assert.ok(!src.includes("const COST_VALUE_EXPR = `(p.stock * COALESCE(p.cost, 0))`"),
      `${rel} no longer values every row at stock × cost`);
  }

  await withTransaction(async (connection) => {
    const insProduct = (id: string, type: string, stock: number, cost: number | null) =>
      connection.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, earns_points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 100, ?, 'Piece', 1, NOW(), NOW())`,
        [id, id, `SKU-${id}`, stock, cost, type],
      );
    const insBatch = (id: string, productId: string, qtyIn: number, remaining: number, unitCost: number) =>
      connection.query(
        `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, created_at, updated_at)
         VALUES (?, ?, CURDATE(), ?, ?, ?, 1, 'adjustment', NOW(), NOW())`,
        [id, productId, qtyIn, remaining, unitCost],
      );

    // Package with 3 wrapped: 2 at ₱40 + 1 at ₱55, and an emptied batch that must not count.
    await insProduct('TEST-PKG-IV-PKG', 'package', 3, null);
    await insBatch('TEST-PKG-IV-B1', 'TEST-PKG-IV-PKG', 2, 2, 40);
    await insBatch('TEST-PKG-IV-B2', 'TEST-PKG-IV-PKG', 1, 1, 55);
    await insBatch('TEST-PKG-IV-B3', 'TEST-PKG-IV-PKG', 5, 0, 999);
    // Package with wrapped stock but no batch rows: falls back (NULL cost -> 0).
    await insProduct('TEST-PKG-IV-NOBATCH', 'package', 2, null);
    // Package with no wrapped stock: not listed.
    await insProduct('TEST-PKG-IV-EMPTY', 'package', 0, null);
    // Standard product: stock × cost, its batches ignored as before.
    await insProduct('TEST-PKG-IV-STD', 'standard', 4, 7);
    await insBatch('TEST-PKG-IV-B4', 'TEST-PKG-IV-STD', 4, 4, 100);
    // Service: never listed.
    await insProduct('TEST-PKG-IV-SVC', 'service', 0, 5);

    const [rows]: any = await connection.query(
      `SELECT p.id, ${stockCostValueExpr()} AS cost_value FROM products p
        WHERE p.id LIKE 'TEST-PKG-IV-%' AND ${valuedProductCondition()}
        ORDER BY p.id`,
    );
    const byId = new Map<string, number>(rows.map((r: any) => [r.id, Number(r.cost_value)]));
    assert.deepEqual([...byId.keys()].sort(), ['TEST-PKG-IV-NOBATCH', 'TEST-PKG-IV-PKG', 'TEST-PKG-IV-STD']);
    assert.ok(near(byId.get('TEST-PKG-IV-PKG'), 135), `package valued from its batches: 2×40 + 1×55 = 135, got ${byId.get('TEST-PKG-IV-PKG')}`);
    assert.ok(near(byId.get('TEST-PKG-IV-NOBATCH'), 0), 'a package with no batches falls back to stock × cost');
    assert.ok(near(byId.get('TEST-PKG-IV-STD'), 28), 'a standard product is unchanged: 4 × 7 = 28');

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-inventory-value: wrapped packages are valued from their batches');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
