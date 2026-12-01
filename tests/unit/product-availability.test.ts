import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isProductUnavailable } from '../../lib/product-availability';

// A product marked Unavailable (Add/Edit Product → Inventory → Availability)
// must not be sold at the POS. The rule is shared by the cart and checkout.

// ─── Only an explicit "Unavailable" blocks ───────────────────────────────
for (const v of ['Unavailable', 'unavailable', ' UNAVAILABLE ']) {
  assert.equal(isProductUnavailable(v), true, `${JSON.stringify(v)} blocks the sale`);
}

// Everything else sells. This gate stops a sale at the till, so a NULL,
// blank or unrecognised legacy value must fail open, never lock a cashier out.
for (const v of ['Available', '', '   ', null, undefined, 'in-stock', 0]) {
  assert.equal(isProductUnavailable(v), false, `${JSON.stringify(v)} must still sell`);
}

// ─── Both gates are wired ────────────────────────────────────────────────
const root = path.resolve(__dirname, '../..');
const usePos = fs.readFileSync(path.join(root, 'app/(app)/pos/pos-content/use-pos.ts'), 'utf8');
assert.match(
  usePos,
  /isProductUnavailable\(product\.availability\)/,
  'handleAddItem (the single route into the cart) must refuse unavailable products',
);

const checkout = fs.readFileSync(path.join(root, 'app/api/pos/checkout/route.ts'), 'utf8');
// The lock + availability guard live in lib/pos/checkout-cart-lock.ts (so the
// lock set, which now includes package components, can be DB-tested — see
// process-sale-leg-package.test.ts). The route must still go through it.
const cartLock = fs.readFileSync(path.join(root, 'lib/pos/checkout-cart-lock.ts'), 'utf8');
assert.match(checkout, /lockCartProducts\(/, 'checkout must take its product locks through lockCartProducts');
assert.match(cartLock, /p\.availability/, 'checkout must read availability inside its product locks');
assert.match(
  cartLock,
  /isProductUnavailable\(row\.availability\)/,
  'checkout must refuse a held/queued/restored cart holding an unavailable product',
);
assert.match(cartLock, /packageBlockingComponent\(/, 'checkout must refuse a package with an unavailable component');
assert.match(checkout, /PRODUCT_UNAVAILABLE/, 'checkout answers with a machine-readable code');

console.log('✓ product-availability tests passed');
