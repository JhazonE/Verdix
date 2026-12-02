/**
 * The legacy multipart CSV product import (Settings → Data Management) must
 * never overwrite a PACKAGE's cost or stock.
 *
 * It wrote `cost = cost_price || 0` and `stock = stock_quantity` absolutely on
 * every matched row. A package's cost is NULL by design, and its stock is
 * wrapped stock backed by inventory_batches — an absolute write with no batch
 * and no movement silently desynchronises the two. Like the JSON path
 * (route.ts), a matched package now skips both; price and the other fields
 * still update, and a standard product behaves as before.
 *
 * Drives the real route handler with multipart/form-data. The route commits
 * through its own connections, so the rows are removed by EXACT id in
 * `finally` (never a LIKE range on a shared table).
 */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { query } from '../../lib/mysql';
import { POST } from '../../app/api/data-management/import/products/route';

const stamp = Date.now();
const PKG = `TEST-PKG-LEG-PKG-${stamp}`;
const STD = `TEST-PKG-LEG-STD-${stamp}`;
const PKG_BARCODE = `TPL-B-PKG-${stamp}`;
const STD_BARCODE = `TPL-B-STD-${stamp}`;
const PKG_NAME = `TEST-PKG-LEG Basket ${stamp}`;
const STD_NAME = `TEST-PKG-LEG Spaghetti ${stamp}`;

async function cleanup() {
  await query(`DELETE FROM product_selling_units WHERE product_id IN (?, ?)`, [PKG, STD]);
  await query(`DELETE FROM products WHERE id IN (?, ?)`, [PKG, STD]);
}

const insProduct = (id: string, name: string, type: string, barcode: string, stock: number, cost: number | null) =>
  query(
    `INSERT INTO products (id, name, sku, barcode, stock, cost, price, type, unit_of_measure, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 10, ?, 'Piece', NOW(), NOW())`,
    [id, name, barcode, barcode, stock, cost, type],
  );

(async () => {
  try {
    await insProduct(PKG, PKG_NAME, 'package', PKG_BARCODE, 3, null);
    await insProduct(STD, STD_NAME, 'standard', STD_BARCODE, 5, 4);

    const csv =
      'name,barcode,cost_price,selling_price,stock_quantity,category\n' +
      `${PKG_NAME},${PKG_BARCODE},55,120,40,General\n` +
      `${STD_NAME},${STD_BARCODE},6,9,12,General\n`;
    const form = new FormData();
    form.append('file', new File([csv], 'products.csv', { type: 'text/csv' }));
    const req = new NextRequest('http://localhost/api/data-management/import/products', {
      method: 'POST',
      body: form,
    });
    const res = await POST(req);
    const body: any = await res.json();
    assert.equal(res.status, 200, `import ok: ${JSON.stringify(body)}`);
    assert.ok(String(body.message).includes('Updated: 2'), `both rows matched: ${body.message}`);

    const row = async (id: string) =>
      ((await query(`SELECT cost, price, stock FROM products WHERE id = ?`, [id])) as any[])[0];

    const pkg = await row(PKG);
    assert.equal(pkg.cost, null, "a package's cost stays NULL");
    assert.equal(Number(pkg.stock), 3, "a package's wrapped stock is not overwritten");
    assert.equal(Number(pkg.price), 120, 'the package price still updates');

    const std = await row(STD);
    assert.equal(Number(std.cost), 6, 'a standard product still takes the sheet cost');
    assert.equal(Number(std.stock), 12, 'and the sheet stock');
    assert.equal(Number(std.price), 9, 'and the sheet price');
  } finally {
    await cleanup();
  }
  console.log('✓ package-legacy-import: the multipart CSV import never overwrites a package cost or stock');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
