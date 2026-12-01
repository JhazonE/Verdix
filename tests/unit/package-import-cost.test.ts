/**
 * Product import must never write a cost onto a PACKAGE.
 *
 * A package's products.cost (and its base unit's cost) is NULL by design — its
 * real cost is the sum of its components. Re-importing a sheet that matches a
 * package by barcode used to write the sheet's cost_price onto both. The route
 * now skips the cost for type 'package', the way applyMatchedItems in
 * lib/price-list-import.ts does; everything else on the row still updates.
 *
 * Drives the real route handler. It commits through its own connections, so
 * everything carries the TEST-PKG-IMP- prefix and is removed in `finally`.
 */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { query } from '../../lib/mysql';
import { POST } from '../../app/api/data-management/import/products/route';

const P = 'TEST-PKG-IMP-';
const stamp = Date.now();
const PKG = `${P}PKG`;
const STD = `${P}STD`;
const PKG_BARCODE = `${P}B-PKG-${stamp}`;
const STD_BARCODE = `${P}B-STD-${stamp}`;

async function cleanup() {
  await query(`DELETE FROM product_selling_units WHERE product_id LIKE ?`, [`${P}%`]);
  await query(`DELETE FROM products WHERE id LIKE ?`, [`${P}%`]);
}

const insProduct = (id: string, name: string, type: string, barcode: string, cost: number | null) =>
  query(
    `INSERT INTO products (id, name, sku, barcode, stock, cost, price, type, unit_of_measure, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, 10, ?, 'Piece', NOW(), NOW())`,
    [id, name, barcode, barcode, cost, type],
  );
const insBaseUnit = (productId: string, cost: number | null) =>
  query(
    `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
     VALUES (?, ?, 'Piece', 1, ?, 10, 1, NOW(), NOW())`,
    [`${productId}-U`, productId, cost],
  );

(async () => {
  await cleanup();
  try {
    await insProduct(PKG, `${P}Noche Buena`, 'package', PKG_BARCODE, null);
    await insBaseUnit(PKG, null);
    await insProduct(STD, `${P}Spaghetti`, 'standard', STD_BARCODE, 4);
    await insBaseUnit(STD, 4);

    const req = new NextRequest('http://localhost/api/data-management/import/products', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        rows: [
          { name: `${P}Noche Buena`, barcode: PKG_BARCODE, cost_price: 55, selling_price: 120 },
          { name: `${P}Spaghetti`, barcode: STD_BARCODE, cost_price: 6, selling_price: 9 },
        ],
      }),
    });
    const res = await POST(req);
    const body: any = await res.json();
    assert.equal(res.status, 200, `import ok: ${JSON.stringify(body)}`);

    const row = async (id: string) =>
      ((await query(
        `SELECT p.cost AS pcost, p.price AS pprice, u.cost AS ucost, u.price AS uprice
           FROM products p JOIN product_selling_units u ON u.product_id = p.id AND u.is_base = 1
          WHERE p.id = ?`,
        [id],
      )) as any[])[0];

    const pkg = await row(PKG);
    assert.equal(pkg.pcost, null, "a package's products.cost stays NULL");
    assert.equal(pkg.ucost, null, "a package's base-unit cost stays NULL");
    assert.equal(Number(pkg.pprice), 120, 'the package price still updates');
    assert.equal(Number(pkg.uprice), 120, 'and so does its base unit price');

    const std = await row(STD);
    assert.equal(Number(std.pcost), 6, 'a standard product still takes the sheet cost');
    assert.equal(Number(std.ucost), 6, 'on its base unit too');
  } finally {
    await cleanup();
  }
  console.log('✓ package-import-cost: re-import never writes a cost onto a package');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
