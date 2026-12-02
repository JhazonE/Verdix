import assert from 'node:assert/strict';
import { query } from '../../lib/mysql';
import {
  addProduct, updateProduct, deleteProduct, getProducts, getProductsCount,
  searchPackageComponentCandidates, getPackageComponentOptions,
} from '../../app/(app)/products/actions';
import { submitPriceUpdateBatch } from '../../app/(app)/products/bulk-price-update/actions';
import { applyMatchedItems } from '../../lib/price-list-import';

// Drives the real back-office server actions for package products end to end:
// addProduct / updateProduct / deleteProduct each open their own transaction
// and commit, so this test cannot roll back. Everything it creates carries the
// TEST-PKG6- prefix (ids, barcodes, warehouse) and is removed in `finally`,
// and also up front in case an earlier run died half way.

const P = 'TEST-PKG6-';
const stamp = Date.now();
const WH = `${P}WH`;
const WH2 = `${P}WH2`;

// Deletes by EXACT primary key, found by a plain (non-locking) read first. A
// locking `DELETE ... WHERE x LIKE 'TEST-PKG6-%'` range-scans the index and
// next-key-locks the rows just past the range — which belong to other unit
// tests running concurrently in their own open transactions (TEST-PKGASM-,
// TEST-PKGWRAP-, ...). That deadlocked the shared runner. Point deletes on
// the primary key lock only this test's own rows.
async function deleteByIds(table: string, where: string, params: unknown[]) {
  const rows: any = await query(`SELECT id FROM ${table} WHERE ${where}`, params);
  const ids = (rows || []).map((r: any) => r.id);
  if (ids.length > 0) await query(`DELETE FROM ${table} WHERE id IN (?)`, [ids]);
}

async function cleanup() {
  // product_package_components cascades from the package; selling units
  // cascade from their product. Components first so no FK blocks anything.
  await deleteByIds('product_package_components', 'package_product_id LIKE ? OR component_product_id LIKE ?', [`${P}%`, `${P}%`]);
  await deleteByIds('sale_items', 'id LIKE ?', [`${P}%`]);
  await deleteByIds('sales_transactions', 'id LIKE ?', [`${P}%`]);
  await deleteByIds('products', 'id LIKE ?', [`${P}%`]);
  await deleteByIds('warehouses', 'id LIKE ?', [`${P}%`]);
}

const insProduct = (id: string, name: string, type: string, wh: string, cost: number | null) =>
  query(
    `INSERT INTO products (id, name, sku, stock, cost, price, type, unit_of_measure, warehouse_id, created_at, updated_at)
     VALUES (?, ?, ?, 50, ?, 10, ?, 'Piece', ?, NOW(), NOW())`,
    [id, name, id, cost, type, wh],
  );
const insUnit = (id: string, productId: string, name: string, factor: number, isBase: number) =>
  query(
    `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 1, ?, NOW(), NOW())`,
    [id, productId, name, factor, isBase],
  );

const SPAG = `${P}SPAG`;
const CHEESE = `${P}CHEESE`;
const FAR = `${P}FAR`;
const SVC = `${P}SVC`;
const U_SPAG = `${P}U-SPAG`;
const U_SPAG_CASE = `${P}U-SPAGCASE`;
const U_CHEESE = `${P}U-CHEESE`;
const U_FAR = `${P}U-FAR`;
const U_SVC = `${P}U-SVC`;

function pkgForm(over: Record<string, unknown> = {}): any {
  return {
    itemType: 'package',
    name: `${P}Noche Buena`,
    barcode: `${P}B${stamp}`,
    description: 'Spaghetti and cheese',
    unitOfMeasure: 'Bundle',
    price: 999,
    warehouse: WH,
    reorderPoint: 0,
    stock: 0,
    priceLevels: [],
    packageComponents: [
      { componentProductId: SPAG, sellingUnitId: U_SPAG_CASE, quantity: 1 },
      { componentProductId: CHEESE, sellingUnitId: U_CHEESE, quantity: 2 },
    ],
    ...over,
  };
}

const rowsFor = async (pkgId: string) =>
  (await query(
    `SELECT component_product_id AS c, component_selling_unit_id AS u, quantity AS q, sort_order AS s
       FROM product_package_components WHERE package_product_id = ? ORDER BY sort_order`,
    [pkgId],
  )) as any[];

(async () => {
  await cleanup();
  try {
    await query(`INSERT INTO warehouses (id, name, created_at, updated_at) VALUES (?, ?, NOW(), NOW()), (?, ?, NOW(), NOW())`, [
      WH, `${P}STORE-${stamp}`, WH2, `${P}BODEGA-${stamp}`,
    ]);
    await insProduct(SPAG, 'Spaghetti', 'standard', WH, 4);
    await insProduct(CHEESE, 'Cheese', 'standard', WH, 6);
    await insProduct(FAR, 'Far Away Sauce', 'standard', WH2, 3);
    await insProduct(SVC, 'Gift Wrapping', 'service', WH, 0);
    await insUnit(U_SPAG, SPAG, 'Piece', 1, 1);
    await insUnit(U_SPAG_CASE, SPAG, 'Case', 12, 0);
    await insUnit(U_CHEESE, CHEESE, 'Piece', 1, 1);
    await insUnit(U_FAR, FAR, 'Piece', 1, 1);
    await insUnit(U_SVC, SVC, 'Session', 1, 1);

    // ─── addProduct: refused recipes write nothing ───────────────────────
    const countPkgs = async () =>
      Number(((await query(`SELECT COUNT(*) AS n FROM products WHERE id LIKE ? AND type = 'package'`, [`${P}%`])) as any[])[0].n);

    const refused = async (over: Record<string, unknown>, pattern: RegExp, why: string) => {
      const before = await countPkgs();
      const r: any = await addProduct(pkgForm(over), 'system', true);
      assert.equal(r.success, false, why);
      assert.match(String(r.message), pattern, `${why}: got "${r.message}"`);
      assert.equal(await countPkgs(), before, `${why}: nothing is written`);
    };
    await refused(
      { packageComponents: [{ componentProductId: FAR, sellingUnitId: U_FAR, quantity: 1 }] },
      /Far Away Sauce.*same warehouse/,
      'a component from another warehouse',
    );
    await refused(
      { packageComponents: [{ componentProductId: CHEESE, sellingUnitId: U_SPAG, quantity: 1 }] },
      /Cheese/,
      'a unit that belongs to another product',
    );
    await refused(
      { packageComponents: [{ componentProductId: `${P}GHOST`, sellingUnitId: U_SPAG, quantity: 1 }] },
      new RegExp(`${P}GHOST`),
      'a product id that does not exist',
    );
    await refused(
      { packageComponents: [{ componentProductId: SVC, sellingUnitId: U_SVC, quantity: 1 }] },
      /Gift Wrapping is a service/,
      'a service component',
    );
    // DECIMAL(12,4) would store 0.00004 as 0.0000: a row that draws nothing.
    // It is rounded to 4 dp BEFORE the > 0 rule, so it is refused instead.
    for (const bad of [0.00004, Infinity, -Infinity, 'abc']) {
      await refused(
        { packageComponents: [{ componentProductId: SPAG, sellingUnitId: U_SPAG, quantity: bad }] },
        /Spaghetti: quantity must be greater than 0/,
        `a quantity of ${String(bad)}`,
      );
    }
    await refused({ packageComponents: [] }, /at least one component/, 'an empty recipe');
    await refused({ warehouse: '' }, /warehouse/i, 'no warehouse');

    // ─── addProduct: a valid package, from a JSON round-tripped payload ──
    // That is exactly the shape the approval queue hands back to addProduct
    // with isInternalFinalization = true.
    const payload = JSON.parse(JSON.stringify(pkgForm({ cost: 77, stock: 9 })));
    const added: any = await addProduct(payload, 'system', true);
    assert.equal(added.success, true, `a valid package saves: ${added.message}`);
    const pkgId: string = added.productId;

    const [prow]: any = await query(`SELECT type, stock, cost, reorder_point, warehouse_id FROM products WHERE id = ?`, [pkgId]);
    assert.equal(prow.type, 'package');
    assert.equal(Number(prow.stock), 0, 'a typed stock is ignored: a package holds none');
    assert.equal(prow.cost, null, 'a package\'s own cost stays NULL');
    assert.equal(prow.warehouse_id, WH);

    const units: any = await query(`SELECT name, barcode, factor, cost, price, is_base FROM product_selling_units WHERE product_id = ?`, [pkgId]);
    assert.equal(units.length, 1, 'exactly one selling unit');
    assert.equal(units[0].is_base, 1);
    assert.equal(units[0].name, 'Bundle', 'named from the form\'s unit of measure');
    assert.equal(units[0].barcode, payload.barcode, 'carries the typed barcode');
    assert.equal(Number(units[0].price), 999, 'carries the typed price');
    assert.equal(units[0].cost, null, 'base cost NULL');

    let rows = await rowsFor(pkgId);
    assert.deepEqual(rows.map((r) => [r.c, r.u, Number(r.q), r.s]), [
      [SPAG, U_SPAG_CASE, 1, 0],
      [CHEESE, U_CHEESE, 2, 1],
    ]);

    // Reads back with its recipe and a cost sum (the Edit dialog seeds from this).
    const [read]: any = await getProducts(undefined, undefined, { id: pkgId });
    assert.equal(read.packageComponents.length, 2);
    assert.equal(read.packageCost, 4 * 12 * 1 + 6 * 2);

    // ─── the tab's component search: standard products in the warehouse ─
    // 'a' matches Spaghetti, Far Away Sauce (other warehouse), Gift Wrapping
    // (a service) and the package itself (a package): only Spaghetti qualifies.
    const found = await searchPackageComponentCandidates('a', WH);
    assert.deepEqual(found.map((f) => f.id), [SPAG]);
    assert.deepEqual(found[0].sellingUnits.map((u) => [u.id, u.isBase]), [[U_SPAG, true], [U_SPAG_CASE, false]], 'base unit first');
    assert.equal(found[0].cost, 4);
    assert.deepEqual(await searchPackageComponentCandidates('', WH), [], 'blank search, no rows');
    const details = await getPackageComponentOptions([CHEESE, SPAG, FAR]);
    assert.deepEqual(details.map((d) => [d.id, d.cost, d.warehouseId]), [[CHEESE, 6, WH], [FAR, 3, WH2], [SPAG, 4, WH]], 'details are not filtered');

    // ─── the cost-driven pricing tools leave packages out ────────────────
    assert.equal((await getProducts(undefined, undefined, { id: pkgId, excludePackages: true })).length, 0, 'excluded from the pricing list');
    assert.equal((await getProducts(undefined, undefined, { id: SPAG, excludePackages: true })).length, 1, 'standard products stay');
    assert.equal(await getProductsCount({ search: `${P}Noche`, excludePackages: true }), 0, 'count agrees with the rows');
    assert.equal(await getProductsCount({ search: `${P}Noche` }), 1, 'and counts it when not excluded');
    // ─── price-list / bulk apply: a package's PRICE may change, its cost never ─
    // applyMatchedItems is the one rule every entry point shares (the Excel
    // upload route calls it directly; submitPriceUpdateBatch goes through it).
    const mk = (productId: string, field: 'price' | 'cost', newValue: number, adjustmentType: any = 'exact') => ({
      productId, baseUnitBarcode: '', barcode: '', productName: productId, field,
      oldValue: 0, newValue, adjustmentType, adjustmentValue: newValue,
    });
    const priceList = await applyMatchedItems([
      mk(pkgId, 'price', 950),
      mk(pkgId, 'cost', 123),
      mk(pkgId, 'price', 40, 'markup'),
      mk(CHEESE, 'price', 15),
      mk(CHEESE, 'cost', 7),
    ]);
    assert.equal(priceList.error, undefined);
    assert.equal(priceList.applied, 3, 'package price + both standard writes');
    assert.deepEqual(priceList.skipped.map((s) => s.productId), [pkgId, pkgId], 'the package cost and markup rows are skipped');
    for (const s of priceList.skipped) assert.match(s.reason, /package/i);
    const [pkgAfter]: any = await query(`SELECT price, cost FROM products WHERE id = ?`, [pkgId]);
    assert.equal(Number(pkgAfter.price), 950, 'a package price can be updated from a price list');
    assert.equal(pkgAfter.cost, null, 'a package\'s products.cost stays NULL');
    const [pkgUnit]: any = await query(`SELECT price, cost FROM product_selling_units WHERE product_id = ? AND is_base = 1`, [pkgId]);
    assert.equal(Number(pkgUnit.price), 950, 'its base unit follows the price');
    assert.equal(pkgUnit.cost, null, 'its base unit cost stays NULL');
    const [chAfter]: any = await query(`SELECT price, cost FROM products WHERE id = ?`, [CHEESE]);
    assert.deepEqual([Number(chAfter.price), Number(chAfter.cost)], [15, 7], 'a standard product in the same batch gets both');
    const [chUnit]: any = await query(`SELECT price, cost FROM product_selling_units WHERE id = ?`, [U_CHEESE]);
    assert.deepEqual([Number(chUnit.price), Number(chUnit.cost)], [15, 7]);

    const bulk = await submitPriceUpdateBatch(WH, [mk(pkgId, 'cost', 50)], 'system', true);
    assert.equal(bulk.skipped?.[0]?.productId, pkgId, 'bulk price update shares the rule');
    assert.equal(((await query(`SELECT cost FROM products WHERE id = ?`, [pkgId])) as any[])[0].cost, null);

    // ─── a component cannot be retyped or moved out from under a package ─
    const spagForm = (over: Record<string, unknown> = {}) => ({
      itemType: 'standard', name: 'Spaghetti', description: 'd', unitOfMeasure: 'Piece',
      price: 10, barcode: `${P}SP${stamp}`, reorderPoint: 0, ...over,
    } as any);
    const moveSpag: any = await updateProduct(SPAG, spagForm({ warehouse: WH2 }));
    assert.equal(moveSpag.success, false, 'moving a component to another warehouse is refused');
    assert.match(String(moveSpag.message), new RegExp(`Used in package\\(s\\): ${P}Noche Buena.*before moving it`));
    assert.equal(((await query(`SELECT warehouse_id FROM products WHERE id = ?`, [SPAG])) as any[])[0].warehouse_id, WH);
    await query(`UPDATE products SET stock = 0 WHERE id = ?`, [SPAG]);
    const retypeSpag: any = await updateProduct(SPAG, spagForm({ itemType: 'service' }));
    assert.equal(retypeSpag.success, false, 'retyping a component is refused');
    assert.match(String(retypeSpag.message), /before changing its type/);
    assert.equal(((await query(`SELECT type FROM products WHERE id = ?`, [SPAG])) as any[])[0].type, 'standard');
    await query(`UPDATE products SET stock = 50 WHERE id = ?`, [SPAG]);
    // An ordinary edit of a component (same type, same warehouse) still saves.
    const editSpag: any = await updateProduct(SPAG, spagForm({ warehouse: WH }));
    assert.equal(editSpag.success, true, `editing a component normally is fine: ${editSpag.message}`);

    // ─── a component's unit used in a recipe cannot be removed ──────────
    const dropCase: any = await updateProduct(SPAG, {
      itemType: 'standard', name: 'Spaghetti', description: 'd', unitOfMeasure: 'Piece',
      price: 10, barcode: `${P}SP${stamp}`, reorderPoint: 0, sellingUnits: [],
    } as any);
    assert.equal(dropCase.success, false, 'removing a unit a package uses is refused');
    assert.equal(dropCase.message, `The "Case" unit is used in package(s): ${P}Noche Buena. Remove it from those packages first.`);
    assert.equal(((await query(`SELECT id FROM product_selling_units WHERE id = ?`, [U_SPAG_CASE])) as any[]).length, 1, 'the unit survives');

    // ─── updateProduct: recipe replaced wholesale ────────────────────────
    const upd: any = await updateProduct(pkgId, pkgForm({
      packageComponents: [{ componentProductId: SPAG, sellingUnitId: U_SPAG, quantity: 3 }],
      price: 899,
      sellingUnits: [],
    }));
    assert.equal(upd.success, true, `recipe edit saves: ${upd.message}`);
    rows = await rowsFor(pkgId);
    assert.deepEqual(rows.map((r) => [r.c, r.u, Number(r.q)]), [[SPAG, U_SPAG, 3]]);
    const [afterUpd]: any = await query(`SELECT stock, cost, type FROM products WHERE id = ?`, [pkgId]);
    assert.equal(Number(afterUpd.stock), 0);
    assert.equal(afterUpd.cost, null);
    const movements: any = await query(`SELECT COUNT(*) AS n FROM stock_movements WHERE product_id = ?`, [pkgId]);
    assert.equal(Number(movements[0].n), 0, 'saving a package never writes a stock movement for it');

    // ─── wrapped stock survives an edit ──────────────────────────────────
    // The Edit dialog loads a DERIVED stock (wrapped + what components supply)
    // and saves it back, so the form's figure (31 here) must never reach
    // products.stock: the assembled packages are whatever is stored, untouched.
    await query(`UPDATE products SET stock = 7 WHERE id = ?`, [pkgId]);
    const keepStock: any = await updateProduct(pkgId, pkgForm({
      name: `${P}Noche Buena Deluxe`,
      packageComponents: [{ componentProductId: SPAG, sellingUnitId: U_SPAG, quantity: 3 }],
      price: 880,
      stock: 31,
      sellingUnits: [],
    }));
    assert.equal(keepStock.success, true, `editing a package with wrapped stock saves: ${keepStock.message}`);
    const [kept]: any = await query(`SELECT name, price, stock, cost, reorder_point, is_perishable FROM products WHERE id = ?`, [pkgId]);
    assert.equal(kept.name, `${P}Noche Buena Deluxe`, 'the rename saved');
    assert.equal(Number(kept.price), 880, 'the price change saved');
    assert.equal(Number(kept.stock), 7, 'wrapped stock is kept, never the form\'s figure and never 0');
    assert.equal(kept.cost, null, 'cost stays NULL');
    assert.equal(Number(kept.reorder_point), 0, 'reorder point stays 0');
    assert.equal(Number(kept.is_perishable), 0);
    const keptMovements: any = await query(`SELECT COUNT(*) AS n FROM stock_movements WHERE product_id = ?`, [pkgId]);
    assert.equal(Number(keptMovements[0].n), 0, 'editing a package writes no stock movement');

    // A package that still holds wrapped packages cannot be retyped: they would be orphaned.
    const retypeWrapped: any = await updateProduct(pkgId, { ...pkgForm(), itemType: 'standard', packageComponents: undefined });
    assert.equal(retypeWrapped.success, false, 'retyping a package with wrapped stock is refused');
    assert.equal(retypeWrapped.message, 'This package still has wrapped stock. Disassemble it first.');
    const retypeService: any = await updateProduct(pkgId, { ...pkgForm(), itemType: 'service', packageComponents: undefined });
    assert.equal(retypeService.success, false, 'so is turning it into a service');
    assert.equal(retypeService.message, 'This package still has wrapped stock. Disassemble it first.');
    const [stillPkg]: any = await query(`SELECT type, stock FROM products WHERE id = ?`, [pkgId]);
    assert.deepEqual([stillPkg.type, Number(stillPkg.stock)], ['package', 7], 'nothing changed');
    // Rename back (later assertions name the package) — still keeps the stock.
    const renameBack: any = await updateProduct(pkgId, pkgForm({
      packageComponents: [{ componentProductId: SPAG, sellingUnitId: U_SPAG, quantity: 3 }],
      price: 899,
      stock: 0,
      sellingUnits: [],
    }));
    assert.equal(renameBack.success, true, `rename back: ${renameBack.message}`);
    assert.equal(Number(((await query(`SELECT stock FROM products WHERE id = ?`, [pkgId])) as any[])[0].stock), 7, 'a form stock of 0 does not wipe it either');
    await query(`UPDATE products SET stock = 0 WHERE id = ?`, [pkgId]);

    // A bad edit is refused and leaves the stored recipe alone.
    const badUpd: any = await updateProduct(pkgId, pkgForm({
      packageComponents: [{ componentProductId: FAR, sellingUnitId: U_FAR, quantity: 1 }],
    }));
    assert.equal(badUpd.success, false);
    assert.match(String(badUpd.message), /same warehouse/);
    assert.deepEqual((await rowsFor(pkgId)).map((r) => r.c), [SPAG], 'unchanged after a refused edit');

    // Self-reference, which only an edit can produce (a new product has no id yet).
    await insUnit(`${P}U-SELF`, pkgId, 'Extra', 1, 0);
    const selfUpd: any = await updateProduct(pkgId, pkgForm({
      packageComponents: [{ componentProductId: pkgId, sellingUnitId: `${P}U-SELF`, quantity: 1 }],
    }));
    assert.equal(selfUpd.success, false);
    assert.match(String(selfUpd.message), /itself/);
    await query(`DELETE FROM product_selling_units WHERE id = ?`, [`${P}U-SELF`]);

    // ─── deleteProduct: a component in use is protected ──────────────────
    const delSpag: any = await deleteProduct(SPAG);
    assert.equal(delSpag.success, false);
    assert.equal(delSpag.message, `Used in package(s): ${P}Noche Buena. Remove it from those packages first.`);
    assert.equal(((await query(`SELECT id FROM products WHERE id = ?`, [SPAG])) as any[]).length, 1, 'still there');

    // ─── type lock once a product has sales ──────────────────────────────
    await query(`INSERT INTO sales_transactions (id, total, created_at, updated_at) VALUES (?, 1, NOW(), NOW())`, [`${P}SALE`]);
    await query(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price) VALUES (?, ?, ?, 'Noche Buena', 1, 999)`,
      [`${P}SI`, `${P}SALE`, pkgId],
    );
    const locked: any = await updateProduct(pkgId, { ...pkgForm(), itemType: 'standard', packageComponents: undefined });
    assert.equal(locked.success, false);
    assert.equal(locked.message, 'This product already has sales; its type can no longer be changed.');
    assert.equal(((await query(`SELECT type FROM products WHERE id = ?`, [pkgId])) as any[])[0].type, 'package');
    // Same type: still editable after sales.
    const sameType: any = await updateProduct(pkgId, pkgForm({
      packageComponents: [{ componentProductId: SPAG, sellingUnitId: U_SPAG, quantity: 2 }],
    }));
    assert.equal(sameType.success, true, `same-type edit after sales is fine: ${sameType.message}`);
    await query(`DELETE FROM sale_items WHERE id = ?`, [`${P}SI`]);

    // Without sales, a package may become standard again; its recipe goes.
    const toStd: any = await updateProduct(pkgId, { ...pkgForm(), itemType: 'standard', packageComponents: undefined });
    assert.equal(toStd.success, true, `package -> standard without sales: ${toStd.message}`);
    assert.equal(((await query(`SELECT type FROM products WHERE id = ?`, [pkgId])) as any[])[0].type, 'standard');
    assert.equal((await rowsFor(pkgId)).length, 0, 'a standard product carries no recipe rows');

    // A stocked standard product cannot silently drop its stock by becoming a package.
    const stockedToPkg: any = await updateProduct(CHEESE, pkgForm({ name: 'Cheese', barcode: `${P}CH${stamp}`, packageComponents: [{ componentProductId: SPAG, sellingUnitId: U_SPAG, quantity: 1 }] }));
    assert.equal(stockedToPkg.success, false);
    assert.match(String(stockedToPkg.message), /stock/i);
    assert.equal(((await query(`SELECT type, stock FROM products WHERE id = ?`, [CHEESE])) as any[])[0].type, 'standard');

    // ─── deleting the package itself is fine, and frees its components ───
    await query(`UPDATE products SET type = 'package', stock = 0 WHERE id = ?`, [pkgId]);
    await query(
      `INSERT INTO product_package_components (id, package_product_id, component_product_id, component_selling_unit_id, quantity, sort_order)
       VALUES (?, ?, ?, ?, 1, 0)`,
      [`${P}R1`, pkgId, SPAG, U_SPAG],
    );
    const delPkg: any = await deleteProduct(pkgId);
    assert.equal(delPkg.success, true, `deleting a package: ${delPkg.message}`);
    assert.equal((await rowsFor(pkgId)).length, 0, 'its recipe rows go with it');
    const delSpag2: any = await deleteProduct(SPAG);
    assert.equal(delSpag2.success, true, 'no longer a component, so deletable');

    console.log('✓ package-product-actions');
  } finally {
    await cleanup();
  }
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
