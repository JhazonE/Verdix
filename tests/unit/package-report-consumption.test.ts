/**
 * The four stock-planning reports count what a package CONSUMED.
 *
 * A package holds no stock; selling it empties its components. Reports that
 * answer "how fast is this item leaving the shelf" read sale_items, which only
 * knows the package, so spaghetti sold inside Noche Buena packages looked
 * slow-moving. They now add the component rows from
 * sale_item_package_components, on exactly the sale-validity and date
 * conditions each report applies to its own POS lines.
 *
 * This calls the REAL route handlers. Those read through the shared pool, so the
 * seed is committed (a rolled-back transaction is invisible to them) and removed
 * again in `finally`, keyed on the TEST-PKG-RC- prefix.
 */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { query, getConnection } from '../../lib/mysql';
import { processSaleLeg } from '../../lib/pos/process-sale-leg';
import { processReturnLeg } from '../../lib/pos/process-return-leg';
import { packageComponentLinesSql } from '../../lib/package-components';
import { GET as velocityGET } from '../../app/api/reports/velocity/route';
import { GET as stockSalesGET } from '../../app/api/reports/stock-sales/route';
import { GET as outOfStockGET } from '../../app/api/reports/out-of-stock/route';
import { GET as salesHistoryGET } from '../../app/api/products/[id]/sales-history/route';

const P = 'TEST-PKG-RC-';
const PKG = `${P}P`;
const A = `${P}A`; // spaghetti, 1 piece per package
const B = `${P}B`; // sauce, 1 case (12) per package
const SALE = `${P}SALE`;

// Explicit ids, never LIKE: a range scan takes gap locks that deadlock with the
// other package tests, which insert TEST-PKG-* rows concurrently.
const PRODUCTS = [PKG, A, B];
const UNITS = [`${P}U-P`, `${P}U-A`, `${P}U-B`, `${P}U-BCASE`];
const BATCHES = [`${P}BATCH-A`, `${P}BATCH-B`, `${P}BATCH-P`];
const RECIPES = [`${P}R1`, `${P}R2`];

async function cleanup() {
  await query(`DELETE FROM sale_items WHERE product_id IN (?)`, [PRODUCTS]); // snapshot rows cascade
  await query(`DELETE FROM sales_transactions WHERE id = ?`, [SALE]);
  await query(`DELETE FROM stock_movements WHERE product_id IN (?)`, [PRODUCTS]);
  await query(`DELETE FROM inventory_batches WHERE id IN (?)`, [BATCHES]);
  await query(`DELETE FROM product_package_components WHERE id IN (?)`, [RECIPES]);
  await query(`DELETE FROM product_selling_units WHERE id IN (?)`, [UNITS]);
  await query(`DELETE FROM products WHERE id IN (?)`, [PRODUCTS]);
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function get(handler: (...a: any[]) => Promise<Response>, url: string, ctx?: unknown) {
  const res = await handler(new NextRequest(`http://localhost${url}`), ctx);
  const body: any = await res.json();
  assert.equal(res.status, 200, `${url} -> ${res.status} ${JSON.stringify(body)}`);
  return body;
}

(async () => {
  await cleanup();
  const conn = await getConnection();
  try {
    // --- the pure SQL builder ----------------------------------------------
    const frag = packageComponentLinesSql('1 = 1');
    for (const part of [
      'pc.component_product_id AS product_id',
      'pc.quantity_base AS base_qty',
      'st.created_at AS sold_at',
      'FROM sale_item_package_components pc',
      'JOIN sale_items si ON si.id = pc.sale_item_id',
      'JOIN sales_transactions st ON si.sale_id = st.id',
      'WHERE (1 = 1)',
      // The package's own (wrapped) part is not component consumption.
      'AND pc.component_product_id <> si.product_id',
    ]) assert.ok(frag.includes(part), `fragment has "${part}"`);

    // --- seed: package P = A x1 piece + B x1 case (12) -----------------------
    const insProduct = (id: string, name: string, type: string, stock: number, cost: number) =>
      conn.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, earns_points, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 10, ?, 'Piece', 1, NOW(), NOW())`,
        [id, name, `SKU-${id}`, stock, cost, type],
      );
    const insUnit = (id: string, productId: string, name: string, factor: number, isBase: number) =>
      conn.query(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, 1, ?, NOW(), NOW())`,
        [id, productId, name, factor, isBase],
      );
    const insBatch = (id: string, productId: string, qty: number, unitCost: number) =>
      conn.query(
        `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type, created_at, updated_at)
         VALUES (?, ?, CURDATE(), ?, ?, ?, 1, 'purchase', NOW(), NOW())`,
        [id, productId, qty, qty, unitCost],
      );
    const insRecipe = (id: string, compId: string, unitId: string, sort: number) =>
      conn.query(
        `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
         VALUES (?, ?, ?, ?, 1, ?)`,
        [id, PKG, compId, unitId, sort],
      );
    await insProduct(PKG, 'RC Noche Buena', 'package', 0, 0);
    await insUnit(`${P}U-P`, PKG, 'Piece', 1, 1);
    await insProduct(A, 'RC Spaghetti', 'standard', 2, 40);
    await insUnit(`${P}U-A`, A, 'Piece', 1, 1);
    await insBatch(`${P}BATCH-A`, A, 2, 40);
    await insProduct(B, 'RC Sauce', 'standard', 24, 2.5);
    await insUnit(`${P}U-B`, B, 'Piece', 1, 1);
    await insUnit(`${P}U-BCASE`, B, 'Case', 12, 0);
    await insBatch(`${P}BATCH-B`, B, 24, 2.5);
    await insRecipe(`${P}R1`, A, `${P}U-A`, 1);
    await insRecipe(`${P}R2`, B, `${P}U-BCASE`, 2);

    await conn.query(
      `INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES (?, 1, NOW(), NOW())`,
      [SALE],
    );
    await processSaleLeg(conn as any, {
      item: { id: PKG, name: 'RC Noche Buena', quantity: 2, price: 999 },
      saleId: SALE, itemIndex: 0, oversellBlock: true,
    });
    await processReturnLeg(conn as any, {
      saleId: SALE,
      item: { productId: PKG, productName: 'RC Noche Buena', quantity: 1, price: 999 },
      posTransId: `${P}RTN`,
      itemIndex: 0,
    });
    // A second line on the same sale sells 1 package entirely from WRAPPED
    // stock: its only snapshot row is the package's own part, which the
    // reports must not count as component consumption (A and B unchanged, and
    // the package's own sales-history counts the line once, not twice).
    await conn.query(`UPDATE products SET stock = 1 WHERE id = ?`, [PKG]);
    await insBatch(`${P}BATCH-P`, PKG, 1, 70);
    const wrappedLine = await processSaleLeg(conn as any, {
      item: { id: PKG, name: 'RC Noche Buena', quantity: 1, price: 999 },
      saleId: SALE, itemIndex: 1, oversellBlock: true,
    });
    const [ownRows]: any = await conn.query(
      `SELECT component_product_id FROM sale_item_package_components WHERE sale_item_id = ?`,
      [wrappedLine.itemId],
    );
    assert.deepEqual(ownRows.map((r: any) => r.component_product_id), [PKG], 'the wrapped line snapshots only its own part');

    // A is now 1 in stock after the return; empty it so it reads as out of stock.
    await conn.query(`UPDATE products SET stock = 0 WHERE id IN (?, ?)`, [A, B]);

    const day = today();
    const range = `startDate=${day}&endDate=${day}&limit=100000`;
    const ids = (rows: any[]) => rows.map((r) => r.id);

    // --- Velocity: fast/slow count the net base units; none tab drops them ---
    const fast = await get(velocityGET, `/api/reports/velocity?type=fast&${range}`);
    const fastA = fast.data.find((r: any) => r.id === A);
    const fastB = fast.data.find((r: any) => r.id === B);
    assert.ok(fastA, 'velocity: spaghetti sold through a package is in the fast/slow list');
    assert.equal(Number(fastA.total_sold), 1, 'velocity: A net = 2 sold - 1 returned');
    assert.equal(Number(fastA.total_revenue), 0, 'velocity: component rows carry no revenue');
    assert.equal(Number(fastB.total_sold), 12, 'velocity: B counts in BASE units (2 cases - 1 case of 12)');
    assert.ok(!ids(fast.data).includes(PKG), 'velocity: the package itself is not a stocked product');

    const none = await get(velocityGET, `/api/reports/velocity?type=none&${range}`);
    assert.ok(!ids(none.data).includes(A), 'velocity: A is not "not moving"');
    assert.ok(!ids(none.data).includes(PKG), 'velocity: the package is not listed as not moving either');

    // --- Stock & Sales Summary ----------------------------------------------
    const ss = await get(stockSalesGET, `/api/reports/stock-sales?${range}&search=RC%20`);
    const ssA = ss.data.find((r: any) => r.id === A);
    const ssB = ss.data.find((r: any) => r.id === B);
    assert.ok(ssA, 'stock-sales: A has movement through the package');
    assert.equal(ssA.qty_sold, 1, 'stock-sales: net sold');
    assert.equal(ssA.qty_returned, 1, 'stock-sales: returned shown on its own');
    assert.equal(ssA.revenue, 0, 'stock-sales: no revenue from component rows');
    assert.equal(ssB.qty_sold, 12, 'stock-sales: B in base units');
    assert.ok(!ids(ss.data).includes(PKG), 'stock-sales: the package is filtered out (p.type = standard)');

    // --- Out of stock: last sold ---------------------------------------------
    const [[saleRow]]: any = await conn.query(`SELECT created_at FROM sales_transactions WHERE id = ?`, [SALE]);
    const oos = await get(outOfStockGET, `/api/reports/out-of-stock?search=RC%20&limit=1000`);
    const oosA = oos.data.find((r: any) => r.id === A);
    assert.ok(oosA, 'out-of-stock: A is listed');
    assert.equal(oosA.last_sold, new Date(saleRow.created_at).toISOString(),
      'out-of-stock: last_sold is the sale the package was in (positive lines only)');
    assert.ok(!ids(oos.data).includes(PKG), 'out-of-stock: package excluded');

    // --- Sales history for A ---------------------------------------------------
    const hist = await get(salesHistoryGET, `/api/products/${A}/sales-history?days=7`, {
      params: Promise.resolve({ id: A }),
    });
    assert.equal(hist.data.total, 1, 'sales-history: A net 1 (2 sold, 1 returned)');
    assert.equal(hist.data.hasSales, true);
    const histPkg = await get(salesHistoryGET, `/api/products/${PKG}/sales-history?days=7`, {
      params: Promise.resolve({ id: PKG }),
    });
    assert.equal(histPkg.data.total, 2,
      "sales-history: the package's own page shows its own package sales (2 - 1 + 1), the wrapped line once");

    // --- A voided sale counts for nothing, exactly as its own lines ------------
    await conn.query(`UPDATE sales_transactions SET status = 'Voided' WHERE id = ?`, [SALE]);
    const fastVoid = await get(velocityGET, `/api/reports/velocity?type=fast&${range}`);
    assert.ok(!fastVoid.data.some((r: any) => r.id === A), 'velocity: voided sale contributes no component sales');
    const histVoid = await get(salesHistoryGET, `/api/products/${A}/sales-history?days=7`, {
      params: Promise.resolve({ id: A }),
    });
    assert.equal(histVoid.data.total, 0, 'sales-history: voided sale contributes no component units');
    const oosVoid = await get(outOfStockGET, `/api/reports/out-of-stock?search=RC%20&limit=1000`);
    assert.equal(oosVoid.data.find((r: any) => r.id === A)?.last_sold, null, 'out-of-stock: voided sale is not a last sale');

    console.log('✓ package-report-consumption');
  } finally {
    conn.release();
    await cleanup();
  }
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
