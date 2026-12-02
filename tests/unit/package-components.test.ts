import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  componentQtyBase,
  packageAvailableQty,
  packageBlockingComponent,
  packageComponentCostSum,
  validatePackageRecipe,
  applyPackageData,
  splitPackageSale,
  packageSellableQty,
  packageSaleBlockedBy,
  PACKAGE_SALES_REFUSAL,
  PACKAGE_STOCK_REFUSAL,
  type PackageComponent,
} from '../../lib/package-components';
import { productSchema as addProductSchema } from '../../app/(app)/products/add-product/product-schema';
import { buildProductSchema as buildEditProductSchema } from '../../app/(app)/products/edit-product/product-schema';

// Small factory: a healthy single-piece component in warehouse W1.
let seq = 0;
function c(over: Partial<PackageComponent> = {}): PackageComponent {
  seq += 1;
  return {
    componentProductId: `C${seq}`,
    componentName: `Component ${seq}`,
    sellingUnitId: `U${seq}`,
    sellingUnitName: 'Piece',
    factor: 1,
    quantity: 1,
    stock: 100,
    availability: null,
    cost: 10,
    warehouseId: 'W1',
    type: 'standard',
    ...over,
  };
}

// ─── availability ────────────────────────────────────────────────────────
// spaghetti 10 pcs x1, cheese 5 pcs x1, sauce 1 case (factor 12) holding 30 pcs x1 case
assert.equal(packageAvailableQty([c({ stock: 10 }), c({ stock: 5 }), c({ stock: 30, factor: 12 })]), 2, '30/12 = 2 is the limiting figure');
assert.equal(packageAvailableQty([]), 0, 'an empty recipe sells nothing');
assert.equal(packageAvailableQty([c({ stock: -3 })]), 0, 'negative stock never yields a negative count');
assert.equal(packageAvailableQty([c({ stock: 7, quantity: 2 })]), 3, 'quantity multiplies the per-package draw');
assert.equal(packageAvailableQty([c({ stock: 7, quantity: 0 })]), 0, 'a zero-quantity row fails closed instead of dividing by zero');

assert.equal(componentQtyBase(c({ quantity: 2, factor: 12 }), 3), 72);

// ─── blocking component ──────────────────────────────────────────────────
assert.equal(
  packageBlockingComponent([c({ componentName: 'Spaghetti' }), c({ componentName: 'Cheese', availability: 'Unavailable' })]),
  'Cheese',
);
assert.notEqual(packageBlockingComponent([c({ availability: ' unavailable ' })]), null, 'matches isProductUnavailable semantics');
assert.equal(packageBlockingComponent([c({ availability: 'Available' }), c({ availability: null })]), null);

// ─── cost ────────────────────────────────────────────────────────────────
assert.equal(packageComponentCostSum([c({ cost: 40, quantity: 1 }), c({ cost: 2.5, quantity: 2, factor: 12 })]), 100);
assert.equal(packageComponentCostSum([c({ cost: 40 }), c({ cost: null })]), null, 'one unknown cost makes the whole sum unknown');
assert.equal(packageComponentCostSum([]), null, 'no recipe, no cost');

// ─── recipe validation ───────────────────────────────────────────────────
const pkg = { id: 'P', warehouseId: 'W1' };
assert.match(validatePackageRecipe(pkg, [])!, /at least one/i);
assert.match(validatePackageRecipe(pkg, [c({ warehouseId: 'W2' })])!, /same warehouse/i);
assert.match(validatePackageRecipe(pkg, [c({ type: 'package' })])!, /cannot contain another package/i);
assert.match(validatePackageRecipe(pkg, [c({ type: 'service' })])!, /service/i);
assert.match(validatePackageRecipe(pkg, [c({ componentProductId: 'P' })])!, /itself/i);
assert.match(validatePackageRecipe(pkg, [c({ sellingUnitId: 'U1' }), c({ sellingUnitId: 'U1' })])!, /twice/i);
assert.match(validatePackageRecipe(pkg, [c({ quantity: 0 })])!, /greater than 0/i);
assert.match(validatePackageRecipe(pkg, [c({ quantity: NaN })])!, /greater than 0/i);
assert.match(validatePackageRecipe(pkg, [c({ quantity: Infinity })])!, /greater than 0/i, 'a non-finite quantity is refused');
assert.equal(validatePackageRecipe(pkg, [c({ warehouseId: 'W1' })]), null);
// A new package has no id yet; the self-reference check must simply not fire.
assert.equal(validatePackageRecipe({ warehouseId: 'W1' }, [c()]), null);

// ─── applyPackageData ────────────────────────────────────────────────────
{
  const product: any = { type: 'package', stock: 0, availability: 'Available' };
  applyPackageData(product, [
    c({ componentName: 'Spaghetti', stock: 10, cost: 4, sellingUnitId: 'U1', sellingUnitName: 'Pack', factor: 2, quantity: 1 }),
    c({ componentName: 'Cheese', stock: 5, availability: 'Unavailable', cost: 6 }),
  ]);
  assert.equal(product.stock, 5, 'wrapped 0 + derived 5');
  assert.equal(product.packageWrappedStock, 0);
  assert.equal(product.packageDerivedStock, 5);
  assert.equal(product.packageBlockedBy, 'Cheese');
  assert.equal(product.availability, 'Available', 'availability is never overwritten (the edit form would save it back)');
  assert.equal(product.packageCost, 4 * 1 * 2 + 6);
  assert.equal(product.packageComponents.length, 2);
  const first = product.packageComponents[0];
  assert.equal(first.componentName, 'Spaghetti');
  assert.equal(first.sellingUnitId, 'U1');
  assert.equal(first.sellingUnitName, 'Pack');
  assert.equal(first.factor, 2);
  assert.equal(first.quantity, 1);
  assert.ok(first.componentProductId);
  assert.doesNotThrow(() => JSON.stringify(product), 'the result must be JSON-serialisable');

  const healthy: any = { type: 'package', stock: 99 };
  applyPackageData(healthy, [c({ stock: 7 })]);
  assert.equal(healthy.packageBlockedBy, null, 'no blocking component is null, not undefined');
  assert.equal(healthy.packageWrappedStock, 99, 'the stored stock is the wrapped stock');
  assert.equal(healthy.packageDerivedStock, 7);
  assert.equal(healthy.stock, 106, 'sellable = wrapped + derived');

  const empty: any = { type: 'package', stock: 0 };
  applyPackageData(empty, []);
  assert.equal(empty.stock, 0, 'an empty recipe with no wrapped stock sells nothing');

  const wrappedOnly: any = { type: 'package', stock: '4.0000', availability: 'Available' };
  applyPackageData(wrappedOnly, []);
  assert.equal(wrappedOnly.stock, 4, 'wrapped stock sells even with an empty recipe (a DECIMAL string is coerced)');
  assert.equal(wrappedOnly.availability, 'Available');

  const negative: any = { type: 'package', stock: -3 };
  applyPackageData(negative, [c({ stock: 7 })]);
  assert.equal(negative.packageWrappedStock, -3, 'wrapped keeps its real (negative) value');
  assert.equal(negative.stock, 7, 'a negative wrapped figure never subtracts from sellable');
  assert.equal(empty.packageBlockedBy, null, 'no blocking name is invented for an empty recipe');
  assert.deepEqual(empty.packageComponents, []);
}

// ─── wrapped-stock selling ───────────────────────────────────────────────
{
  const cheese5 = c({ componentName: 'Cheese', stock: 5 });
  const spaghetti10 = c({ componentName: 'Spaghetti', stock: 10 });
  assert.deepEqual(splitPackageSale(5, 3), { fromStock: 3, fromComponents: 2 });
  assert.deepEqual(splitPackageSale(2, 10), { fromStock: 2, fromComponents: 0 });
  assert.deepEqual(splitPackageSale(4, 0), { fromStock: 0, fromComponents: 4 });
  assert.deepEqual(splitPackageSale(4, -2), { fromStock: 0, fromComponents: 4 }); // negative wrapped never adds
  // Wrapped stock counts whole packages: a stray fraction is floored, never sold.
  assert.deepEqual(splitPackageSale(3, 2.5), { fromStock: 2, fromComponents: 1 });
  assert.deepEqual(splitPackageSale(3, 0.9), { fromStock: 0, fromComponents: 3 });
  assert.deepEqual(splitPackageSale(1, 1.999), { fromStock: 1, fromComponents: 0 });
  assert.equal(packageSellableQty(18, [cheese5, spaghetti10]), 23);
  assert.equal(packageSellableQty(-3, [cheese5]), 5);
  assert.equal(packageSaleBlockedBy({ packageWrappedStock: 18, packageBlockedBy: 'Cheese' }, 2), null);
  assert.equal(packageSaleBlockedBy({ packageWrappedStock: 1, packageBlockedBy: 'Cheese' }, 2), 'Cheese');
  assert.equal(packageSaleBlockedBy({ packageWrappedStock: 2, packageBlockedBy: 'Cheese' }, 2), null, 'exactly covered by wrapped stock');
  assert.equal(packageSaleBlockedBy({ packageWrappedStock: 0, packageBlockedBy: null }, 2), null, 'nothing blocking');
}

// ─── constants ───────────────────────────────────────────────────────────
assert.equal(PACKAGE_SALES_REFUSAL, 'Package products can only be sold from the POS.');
assert.equal(PACKAGE_STOCK_REFUSAL, 'Package products have no stock of their own.');

// ─── the pure module must stay client-safe ───────────────────────────────
// The client Package Contents tab imports it; a lib/mysql import breaks
// `next build` only, which neither typecheck nor these tests would catch.
const src = fs.readFileSync(path.join(__dirname, '../../lib/package-components.ts'), 'utf8');
assert.ok(!/from\s+['"][^'"]*mysql['"]/.test(src), 'lib/package-components.ts must not import lib/mysql');
assert.ok(!/from\s+['"][^'"]*package-components-db['"]/.test(src), 'lib/package-components.ts must not import the db module');
// The client tab itself: only the pure module and server-action references.
const tabSrc = fs.readFileSync(path.join(__dirname, '../../app/(app)/products/package-contents-tab.tsx'), 'utf8');
assert.ok(/^'use client';/.test(tabSrc), 'package-contents-tab.tsx is a client component');
assert.ok(!/from\s+['"][^'"]*(mysql|package-components-db)['"]/.test(tabSrc), 'the client tab must not import server-only modules');

// ─── product form schemas (Task 6) ───────────────────────────────────────
{
  const validPackage = {
    itemType: 'package',
    name: 'Noche Buena Package',
    barcode: 'PKG-001',
    description: 'Spaghetti, sauce and cheese',
    unitOfMeasure: 'Piece',
    price: 999,
    warehouse: 'W1',
    packageComponents: [
      { componentProductId: 'SPAG', sellingUnitId: 'U-SPAG', quantity: 1 },
      { componentProductId: 'SAUCE', sellingUnitId: 'U-SAUCE', quantity: 2 },
    ],
  };
  const ok = addProductSchema.safeParse(validPackage);
  assert.ok(ok.success, `a valid package parses: ${!ok.success ? JSON.stringify(ok.error.issues) : ''}`);
  if (ok.success) {
    const v: any = ok.data;
    assert.equal(v.stock, 0, 'a package defaults its stock to 0');
    assert.equal(v.reorderPoint, 0);
    assert.equal(v.packageComponents.length, 2, 'the recipe survives parsing');
    assert.equal(v.packageComponents[1].quantity, 2);
  }

  const fails = (over: Record<string, unknown>, path: string, why: string) => {
    const r = addProductSchema.safeParse({ ...validPackage, ...over });
    assert.equal(r.success, false, why);
    if (!r.success) {
      assert.ok(r.error.issues.some((i) => i.path[0] === path), `${why} (expected an issue on ${path}, got ${JSON.stringify(r.error.issues.map((i) => i.path))})`);
    }
  };
  fails({ packageComponents: [] }, 'packageComponents', 'an empty recipe is rejected');
  fails({ packageComponents: undefined }, 'packageComponents', 'a missing recipe is rejected');
  fails({ stock: 5 }, 'stock', 'a package cannot carry stock of its own');
  fails({ reorderPoint: 3 }, 'reorderPoint', 'a package has no reorder point');
  fails({ warehouse: undefined }, 'warehouse', 'a package requires a warehouse (components are matched against it)');
  fails({ warehouse: '' }, 'warehouse', 'a blank warehouse is no warehouse');
  fails({ cost: 10 }, 'cost', 'a package has no typed cost; it is the sum of its components');
  fails({ sellingUnits: [{ name: 'Box', factor: 2, price: 1 }] }, 'sellingUnits', 'a package has exactly one (base) selling unit');
  fails({ supplierMappings: [] }, 'supplierMappings', 'a package is never purchased');
  fails({ isPerishable: true }, 'isPerishable', 'a package is not itself perishable');
  fails({ additionalWarehouses: [{ warehouseId: 'W2' }] }, 'additionalWarehouses', 'a package lives in one warehouse');
  fails({ parentId: 'X' }, 'parentId', 'a package has no family');
  fails(
    { packageComponents: [{ componentProductId: 'SPAG', sellingUnitId: 'U-SPAG', quantity: 0 }] },
    'packageComponents',
    'a component quantity must be greater than 0',
  );
  fails(
    { packageComponents: [{ componentProductId: '', sellingUnitId: 'U-SPAG', quantity: 1 }] },
    'packageComponents',
    'every row needs a product',
  );

  // The other two branches are untouched by the package branch.
  assert.ok(
    addProductSchema.safeParse({ ...validPackage, itemType: 'standard', packageComponents: undefined, stock: 5 }).success,
    'a standard product still parses with stock',
  );

  // Edit Product's schema is a plain object built per stored type.
  const editBase = {
    name: 'Noche Buena Package',
    barcode: 'PKG-001',
    description: 'd',
    unitOfMeasure: 'Piece',
    price: 999,
    warehouse: 'W1',
    conversionFactors: [],
    packageComponents: validPackage.packageComponents,
  };
  const editPkg = buildEditProductSchema('package');
  assert.ok(editPkg.safeParse(editBase).success, 'edit: a valid package parses');
  const editEmpty = editPkg.safeParse({ ...editBase, packageComponents: [] });
  assert.equal(editEmpty.success, false, 'edit: an empty recipe is rejected');
  if (!editEmpty.success) assert.ok(editEmpty.error.issues.some((i) => i.path[0] === 'packageComponents'));
  const editNoWh = editPkg.safeParse({ ...editBase, warehouse: '' });
  assert.equal(editNoWh.success, false, 'edit: a package requires a warehouse');
  if (!editNoWh.success) assert.ok(editNoWh.error.issues.some((i) => i.path[0] === 'warehouse'));
  // Stored standard/service products have no recipe and must not need one.
  assert.ok(buildEditProductSchema(false).safeParse({ ...editBase, packageComponents: undefined, warehouse: '' }).success, 'edit: standard unaffected');
  assert.ok(buildEditProductSchema(true).safeParse({ ...editBase, packageComponents: undefined }).success, 'edit: service unaffected');
  assert.ok(buildEditProductSchema('standard').safeParse({ ...editBase, packageComponents: undefined }).success, 'edit: type name accepted');
}

console.log('✓ package-components');
