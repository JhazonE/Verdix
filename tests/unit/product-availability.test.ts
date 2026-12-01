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
assert.match(checkout, /p\.availability/, 'checkout must read availability inside its product locks');
assert.match(
  checkout,
  /isProductUnavailable\(row\.availability\)/,
  'checkout must refuse a held/queued/restored cart holding an unavailable product',
);
assert.match(checkout, /PRODUCT_UNAVAILABLE/, 'checkout answers with a machine-readable code');

console.log('✓ product-availability tests passed');
