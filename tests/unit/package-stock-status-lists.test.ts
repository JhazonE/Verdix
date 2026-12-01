/**
 * Packages never appear in the SQL-side stock-status lists.
 *
 * A package holds no stock of its own: its stored `products.stock` is 0 and the
 * figure people see is derived from its components. The SQL filters read the
 * stored column, so without an explicit exclusion every package would flood the
 * out-of-stock list while it is perfectly sellable. An out-of-stock STANDARD
 * product must still be listed.
 *
 * Seeds are committed (the actions read through the shared pool) and removed in
 * `finally`, keyed on the TEST-PKG9- prefix.
 */
import assert from 'node:assert/strict';
import { query } from '../../lib/mysql';
import {
  getProducts, getProductsCount, getLowStockProducts, getOutOfStockProducts, getLowStockAlerts,
} from '../../app/(app)/products/actions';
import { getStockStatus } from '../../app/(app)/inventory/use-stock-status';
import { MySqlProductRepository } from '../../src/infrastructure/repositories/MySqlProductRepository';

const P = 'TEST-PKG9-';
const WH = `${P}WH`;
const OUT = `${P}OUT`; // standard, stock 0
const LOW = `${P}LOW`; // standard, stock 1, reorder 5
const PKG = `${P}PKG`; // package, stored stock 0
const DIRTY = `${P}DIRTY`; // package whose stored stock was somehow left at 1
const PRODUCTS = [OUT, LOW, PKG, DIRTY];

async function cleanup() {
  await query(`DELETE FROM products WHERE id IN (?)`, [PRODUCTS]);
  await query(`DELETE FROM warehouses WHERE id = ?`, [WH]);
}

const ins = (id: string, type: string, stock: number, reorder: number) =>
  query(
    `INSERT INTO products (id, name, sku, stock, reorder_point, cost, price, type, unit_of_measure, warehouse_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 10, ?, 'Piece', ?, NOW(), NOW())`,
    [id, id, id, stock, reorder, type, WH],
  );

(async () => {
  await cleanup();
  try {
    await query(`INSERT INTO warehouses (id, name, created_at, updated_at) VALUES (?, ?, NOW(), NOW())`, [WH, `${P}WH-${Date.now()}`]);
    await ins(OUT, 'standard', 0, 0);
    await ins(LOW, 'standard', 1, 5);
    await ins(PKG, 'package', 0, 0);
    await ins(DIRTY, 'package', 1, 5);

    const ids = (rows: any[]) => new Set(rows.map((r) => r.id));
    const mine = (s: Set<string>) => [...s].filter((i) => i.startsWith(P)).sort();

    const out = ids(await getOutOfStockProducts());
    assert.ok(out.has(OUT), 'out-of-stock list keeps an out-of-stock standard product');
    assert.ok(!out.has(PKG) && !out.has(DIRTY), 'out-of-stock list excludes packages');

    const low = ids(await getLowStockProducts());
    assert.ok(low.has(LOW), 'low-stock list keeps a low-stock standard product');
    assert.ok(!low.has(PKG) && !low.has(DIRTY), `low-stock list excludes packages (got ${mine(low)})`);

    const alerts = ids(await getLowStockAlerts());
    assert.ok(!alerts.has(PKG) && !alerts.has(DIRTY), 'low-stock alerts exclude packages');

    for (const [status, keep] of [['out-of-stock', OUT], ['low-stock', LOW]] as const) {
      const rows = (await getProducts(undefined, undefined, { status, warehouse: WH })) as any[];
      const got = ids(rows);
      assert.ok(got.has(keep), `getProducts status=${status} keeps the standard product`);
      assert.ok(!got.has(PKG) && !got.has(DIRTY), `getProducts status=${status} excludes packages (got ${mine(got)})`);
      const n = await getProductsCount({ status, warehouse: WH });
      assert.equal(n, rows.length, `getProductsCount status=${status} agrees with the rows`);
      assert.equal(n, 1, `getProductsCount status=${status} counts only the standard product`);
    }

    // The transfer / shelf boards ask for inStock: stock they can act on. A
    // package is never movable stock, even if its stored column is non-zero.
    const repo = new MySqlProductRepository();
    const inStock = await repo.findAll(100, 0, { warehouseId: WH, inStock: true } as any);
    const got = new Set(inStock.map((p: any) => p.id));
    assert.ok(got.has(LOW), 'inStock keeps a stocked standard product');
    assert.ok(!got.has(DIRTY) && !got.has(PKG), 'inStock excludes packages');
    const total = await repo.countAll({ warehouseId: WH, inStock: true } as any);
    assert.equal(total, inStock.length, 'inStock count agrees with the rows');

    // The inventory badge: a package with derived stock never wears the
    // low-stock / out-of-stock colour, even under the global floor.
    const avail = getStockStatus(4, 0, 'package', 10);
    assert.equal(avail.stockStatus, 'package');
    assert.equal(avail.badgeVariant, 'outline');
    assert.equal(getStockStatus(0, 0, 'package', 10).stockStatus, 'out-of-stock', 'a package that cannot be made is out of stock');
    assert.equal(getStockStatus(4, 0, 'standard', 10).stockStatus, 'low-stock', 'standard ladder unchanged');

    console.log('package-stock-status-lists: all assertions passed');
  } finally {
    await cleanup();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
