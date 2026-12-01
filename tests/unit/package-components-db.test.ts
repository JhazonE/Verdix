import assert from 'node:assert/strict';
import { withTransaction } from '../../lib/mysql';
import {
  loadPackageComponents,
  assertNoPackages,
  loadComponentCandidates,
  replacePackageComponents,
  packagesContaining,
  productHasSales,
  PackageRecipeError,
} from '../../lib/package-components-db';
import { validatePackageRecipe } from '../../lib/package-components';

(async () => {
  // Empty inputs never touch the database.
  assert.equal((await loadPackageComponents([])).size, 0);
  await assertNoPackages([], 'should not throw');

  await withTransaction(async (connection) => {
    const insProduct = (id: string, name: string, type: string, stock: number, cost: number | null, availability: string | null, wh: string | null) =>
      connection.query(
        `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, availability, warehouse_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 10, ?, 'Piece', ?, ?, NOW(), NOW())`,
        [id, name, `SKU-${id}`, stock, cost, type, availability, wh],
      );
    const insUnit = (id: string, productId: string, name: string, factor: number, isBase: number) =>
      connection.query(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, 1, ?, NOW(), NOW())`,
        [id, productId, name, factor, isBase],
      );
    const insRow = (id: string, pkgId: string, compId: string, unitId: string, qty: number, sort: number) =>
      connection.query(
        `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, pkgId, compId, unitId, qty, sort],
      );

    // products.warehouse_id has an FK to warehouses; rolled back with the rest.
    await connection.query(
      `INSERT INTO warehouses (id, name, created_at, updated_at) VALUES ('TEST-WH', 'TEST-PKG-WAREHOUSE', NOW(), NOW())`,
    );

    await insProduct('TEST-PKG-1','Test Package', 'package', 0, null, null, 'TEST-WH');
    await insProduct('TEST-PKG-2', 'Test Package Two', 'package', 0, null, null, 'TEST-WH');
    await insProduct('TEST-PKG-EMPTY', 'Package No Recipe', 'package', 0, null, null, 'TEST-WH');
    await insProduct('TEST-PKG-STD', 'Plain Product', 'standard', 5, 1, null, 'TEST-WH');
    await insProduct('TEST-PKG-SPAG', 'Spaghetti', 'standard', 30, 4, null, 'TEST-WH');
    await insProduct('TEST-PKG-SAUCE', 'Sauce', 'standard', 24, 2.5, 'Unavailable', 'TEST-WH');
    await insUnit('TEST-PKG-U-SPAG', 'TEST-PKG-SPAG', 'Piece', 1, 1);
    await insUnit('TEST-PKG-U-SAUCE', 'TEST-PKG-SAUCE', 'Case', 12, 0);
    await insUnit('TEST-PKG-U-GONE', 'TEST-PKG-SAUCE', 'Doomed', 6, 0);

    // sort_order deliberately opposite to insert order.
    await insRow('TEST-PKG-R1', 'TEST-PKG-1', 'TEST-PKG-SAUCE', 'TEST-PKG-U-SAUCE', 2, 2);
    await insRow('TEST-PKG-R2', 'TEST-PKG-1', 'TEST-PKG-SPAG', 'TEST-PKG-U-SPAG', 3, 1);
    // Orphans: a deleted product, and a deleted selling unit.
    await insRow('TEST-PKG-R3', 'TEST-PKG-2', 'TEST-PKG-NOPRODUCT', 'TEST-PKG-NOUNIT', 1, 1);
    await insRow('TEST-PKG-R4', 'TEST-PKG-2', 'TEST-PKG-SAUCE', 'TEST-PKG-U-GONE', 1, 2);
    await connection.query(`DELETE FROM product_selling_units WHERE id = 'TEST-PKG-U-GONE'`);

    const map = await loadPackageComponents(['TEST-PKG-1', 'TEST-PKG-2', 'TEST-PKG-EMPTY'], connection);
    assert.equal(map.size, 2, 'a package with no recipe rows is absent from the map');
    assert.equal(map.has('TEST-PKG-EMPTY'), false);

    const one = map.get('TEST-PKG-1')!;
    assert.deepEqual(one.map((x) => x.componentProductId), ['TEST-PKG-SPAG', 'TEST-PKG-SAUCE'], 'ordered by sort_order');
    assert.deepEqual(one[0], {
      componentProductId: 'TEST-PKG-SPAG', componentName: 'Spaghetti',
      sellingUnitId: 'TEST-PKG-U-SPAG', sellingUnitName: 'Piece', factor: 1,
      quantity: 3, stock: 30, availability: null, cost: 4,
      warehouseId: 'TEST-WH', type: 'standard',
    });
    assert.equal(one[1].factor, 12);
    assert.equal(one[1].quantity, 2);
    assert.equal(one[1].cost, 2.5);
    assert.equal(one[1].availability, 'Unavailable');
    assert.equal(typeof one[1].stock, 'number', 'DECIMAL columns come back as numbers');

    const two = map.get('TEST-PKG-2')!;
    assert.equal(two.length, 2, 'orphan rows are returned, not dropped');
    for (const o of two) {
      assert.equal(o.availability, 'Unavailable', 'an orphan blocks the package');
      assert.equal(o.stock, 0);
      assert.equal(o.cost, null);
      assert.equal(o.factor, 1);
    }
    assert.equal(two[0].componentName, '(missing component)');
    assert.equal(two[0].componentProductId, 'TEST-PKG-NOPRODUCT');
    assert.equal(two[0].sellingUnitId, 'TEST-PKG-NOUNIT');

    await assertNoPackages(['TEST-PKG-STD', 'TEST-PKG-SPAG'], 'nope', connection);
    await assert.rejects(() => assertNoPackages(['TEST-PKG-STD', 'TEST-PKG-1'], 'nope: package', connection), /nope: package/);

    // ─── loadComponentCandidates: built from what was SUBMITTED ──────────
    assert.deepEqual(await loadComponentCandidates([], connection), [], 'no rows, no query');
    const cands = await loadComponentCandidates(
      [
        { componentProductId: 'TEST-PKG-SAUCE', sellingUnitId: 'TEST-PKG-U-SAUCE', quantity: 2 },
        { componentProductId: 'TEST-PKG-SPAG', sellingUnitId: 'TEST-PKG-U-SPAG', quantity: 3 },
      ],
      connection,
    );
    assert.deepEqual(cands.map((x) => x.componentProductId), ['TEST-PKG-SAUCE', 'TEST-PKG-SPAG'], 'submitted order is kept');
    assert.deepEqual(cands[1], {
      componentProductId: 'TEST-PKG-SPAG', componentName: 'Spaghetti',
      sellingUnitId: 'TEST-PKG-U-SPAG', sellingUnitName: 'Piece', factor: 1,
      quantity: 3, stock: 30, availability: null, cost: 4,
      warehouseId: 'TEST-WH', type: 'standard',
    });
    assert.equal(cands[0].factor, 12, 'the submitted unit\'s own factor');
    assert.equal(cands[0].sellingUnitName, 'Case');

    // A stored recipe is irrelevant: TEST-PKG-1's rows are not what was sent.
    const pkgAsComponent = await loadComponentCandidates(
      [{ componentProductId: 'TEST-PKG-2', sellingUnitId: 'TEST-PKG-U-PKG2', quantity: 1 }],
      connection,
    ).catch((e) => e);
    assert.ok(pkgAsComponent instanceof Error, 'a package with no such unit is refused');

    // The type/warehouse/service checks are validatePackageRecipe's job; the
    // loader must report the real type so it can make them.
    await insUnit('TEST-PKG-U-PKG2', 'TEST-PKG-2', 'Piece', 1, 1);
    const pkgRow = await loadComponentCandidates(
      [{ componentProductId: 'TEST-PKG-2', sellingUnitId: 'TEST-PKG-U-PKG2', quantity: 1 }],
      connection,
    );
    assert.equal(pkgRow[0].type, 'package');
    assert.match(validatePackageRecipe({ warehouseId: 'TEST-WH' }, pkgRow)!, /cannot contain another package/);

    // A unit that belongs to a DIFFERENT product: Sauce's case submitted under Spaghetti.
    await assert.rejects(
      () => loadComponentCandidates(
        [{ componentProductId: 'TEST-PKG-SPAG', sellingUnitId: 'TEST-PKG-U-SAUCE', quantity: 1 }],
        connection,
      ),
      (e: any) => e instanceof PackageRecipeError && /Spaghetti/.test(e.message) && /unit/i.test(e.message),
      'a foreign unit fails naming the component',
    );
    // A product id that does not exist.
    await assert.rejects(
      () => loadComponentCandidates(
        [{ componentProductId: 'TEST-PKG-GHOST', sellingUnitId: 'TEST-PKG-U-SPAG', quantity: 1 }],
        connection,
      ),
      (e: any) => e instanceof PackageRecipeError && /TEST-PKG-GHOST/.test(e.message),
      'an unknown product fails naming the submitted id',
    );
    // A blank row.
    await assert.rejects(
      () => loadComponentCandidates([{ componentProductId: '', sellingUnitId: '', quantity: 1 }], connection),
      (e: any) => e instanceof PackageRecipeError,
      'a row without a product is refused',
    );

    // ─── the other write-side helpers ────────────────────────────────────
    await replacePackageComponents(connection, 'TEST-PKG-1', [
      { componentProductId: 'TEST-PKG-SPAG', sellingUnitId: 'TEST-PKG-U-SPAG', quantity: 4 },
    ]);
    const replaced = (await loadPackageComponents(['TEST-PKG-1'], connection)).get('TEST-PKG-1')!;
    assert.equal(replaced.length, 1, 'rows are replaced wholesale, not appended');
    assert.equal(replaced[0].quantity, 4);
    await replacePackageComponents(connection, 'TEST-PKG-1', []);
    assert.equal((await loadPackageComponents(['TEST-PKG-1'], connection)).has('TEST-PKG-1'), false, 'empty clears');

    await replacePackageComponents(connection, 'TEST-PKG-1', [
      { componentProductId: 'TEST-PKG-SPAG', sellingUnitId: 'TEST-PKG-U-SPAG', quantity: 1 },
    ]);
    assert.deepEqual(await packagesContaining('TEST-PKG-SPAG', connection), ['Test Package']);
    assert.deepEqual(await packagesContaining('TEST-PKG-STD', connection), []);

    assert.equal(await productHasSales('TEST-PKG-STD', connection), false);
    await connection.query(`INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES ('TEST-PKG-SALE', 1, NOW(), NOW())`);
    await connection.query(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price) VALUES ('TEST-PKG-SI', 'TEST-PKG-SALE', 'TEST-PKG-STD', 'Plain', 1, 1)`,
    );
    assert.equal(await productHasSales('TEST-PKG-STD', connection), true);

    throw new Error('__TEST_ROLLBACK__');
  }).catch((e: any) => {
    if (e.message !== '__TEST_ROLLBACK__') throw e;
  });

  console.log('✓ package-components-db');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
