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
  PACKAGE_SALES_REFUSAL,
  PACKAGE_STOCK_REFUSAL,
  type PackageComponent,
} from '../../lib/package-components';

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
  assert.equal(product.stock, 5, 'stock is the derived availability');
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

  const empty: any = { type: 'package', stock: 99 };
  applyPackageData(empty, []);
  assert.equal(empty.stock, 0, 'an empty recipe sells nothing');
  assert.equal(empty.packageBlockedBy, null, 'no blocking name is invented for an empty recipe');
  assert.deepEqual(empty.packageComponents, []);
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

console.log('✓ package-components');
