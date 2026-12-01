import assert from 'node:assert/strict';
import { isService, isPackage, holdsOwnStock, PRODUCT_TYPES } from '../../lib/product-type';

assert.equal(isService({ type: 'service' }), true, 'service product');
assert.equal(isService({ type: 'standard' }), false, 'standard product');

// A missing or unknown type must read as standard. This direction matters:
// a SELECT that forgets the column must never silently disable stock
// deduction on a real product.
assert.equal(isService({}), false, 'undefined type falls back to standard');
assert.equal(isService({ type: null }), false, 'null type falls back to standard');
assert.equal(isService({ type: 'bundle' }), false, 'unknown type falls back to standard');

assert.equal(isPackage({ type: 'package' }), true, 'package product');
assert.equal(isPackage({ type: 'standard' }), false, 'standard is not a package');
assert.equal(isPackage({}), false, 'undefined type is not a package');
assert.equal(isPackage({ type: 'bundle' }), false, 'unknown type is not a package');
assert.equal(isService({ type: 'package' }), false, 'a package is goods, not a service');

assert.deepEqual([...PRODUCT_TYPES], ['standard', 'service', 'package'], 'all types exposed');

// holdsOwnStock: what a purchase / bad-order / stock-adjustment picker may
// offer. Neither a service nor a package has stock of its own; an absent or
// unknown type is still an ordinary stocked product.
assert.equal(holdsOwnStock({ type: 'standard' }), true);
assert.equal(holdsOwnStock({}), true, 'absent type behaves as standard');
assert.equal(holdsOwnStock({ type: null }), true, 'null type behaves as standard');
assert.equal(holdsOwnStock({ type: 'service' }), false);
assert.equal(holdsOwnStock({ type: 'package' }), false);
const pickable = [{ type: 'standard' }, { type: 'service' }, { type: 'package' }, {}].filter(holdsOwnStock);
assert.equal(pickable.length, 2, 'pickers keep standard and untyped rows only');

// The picker filters themselves must use it (they read `p.type !== 'service'`
// before, which let packages through).
import { readFileSync } from 'node:fs';
for (const f of [
  'app/(app)/purchases/add-purchase-order/product-selector.tsx',
  'app/(app)/purchases/bad-orders/record-bad-order/product-selector.tsx',
  'app/(app)/inventory/bulk-adjustment/use-bulk-adjustment.ts',
]) {
  const src = readFileSync(f, 'utf8');
  assert.ok(!src.includes("p.type !== 'service'"), `${f} still filters services only`);
  assert.ok(src.includes('holdsOwnStock'), `${f} filters with holdsOwnStock`);
}

console.log('product-type: all assertions passed');
