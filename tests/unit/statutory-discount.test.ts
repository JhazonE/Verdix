import assert from 'node:assert/strict';
import { lineMoney, cartTotal } from '../../lib/line-money';
import { allocateLineTotals, toCents } from '../../lib/line-allocation';
import { readingTotals } from '../../lib/reading-totals';

// SC / PWD / Solo Parent sales are VAT-EXEMPT, not merely discounted: the VAT
// comes out of the shelf price first and the statutory rate applies to what is
// left. The POS took 20% straight off the VAT-inclusive price and labelled the
// result VAT-exempt, so a ₱112 item cost the customer 89.60 instead of 80.00.

const sc = (over: Record<string, unknown> = {}) => ({
  price: 112, quantity: 1, discount: 20, discountType: 'senior', taxType: 'VAT', ...over,
});

// --- the headline case ------------------------------------------------------
assert.deepEqual(lineMoney(sc()), { gross: 112, vatExemption: 12, discount: 20, net: 80 });
assert.deepEqual(lineMoney(sc({ discountType: 'pwd' })), { gross: 112, vatExemption: 12, discount: 20, net: 80 });
assert.deepEqual(
  lineMoney(sc({ discountType: 'solo_parent', discount: 10 })),
  { gross: 112, vatExemption: 12, discount: 10, net: 90 },
);

// --- centavos: every figure is whole centavos and the row foots -------------
for (const [price, quantity] of [[100, 1], [12.99, 1], [12.99, 5], [0.05, 1], [1234.56, 3]]) {
  const m = lineMoney(sc({ price, quantity }));
  assert.equal(
    toCents(m.gross) - toCents(m.vatExemption) - toCents(m.discount), toCents(m.net),
    `gross − VAT − discount must equal net for ${price} × ${quantity}`,
  );
  assert.equal(m.net, toCents(m.net) / 100, 'net is a whole number of centavos');
}
assert.deepEqual(lineMoney(sc({ price: 100 })), { gross: 100, vatExemption: 10.71, discount: 17.86, net: 71.43 });

// --- nothing to remove: the item carries no VAT -----------------------------
for (const taxType of ['VAT_EXEMPT', 'NON_VAT', 'ZERO_RATED']) {
  assert.deepEqual(lineMoney(sc({ taxType })), { gross: 112, vatExemption: 0, discount: 22.4, net: 89.6 }, taxType);
}
assert.equal(lineMoney(sc(), 'NON_VAT').vatExemption, 0, 'a non-VAT store charged no VAT to remove');
// The cart often carries only the product's free-text vat_status.
assert.equal(lineMoney(sc({ taxType: undefined, vatStatus: 'VAT Exempt' })).vatExemption, 0);
assert.equal(lineMoney(sc({ taxType: undefined, vatStatus: 'Subject to 12% VAT' })).net, 80);

// --- ordinary discounts are untouched ---------------------------------------
assert.deepEqual(lineMoney(sc({ discountType: 'percent' })), { gross: 112, vatExemption: 0, discount: 22.4, net: 89.6 });
assert.equal(lineMoney(sc({ discountType: undefined, discount: 0 })).net, 112);
assert.equal(lineMoney(sc({ discount: 0 })).vatExemption, 0, 'a type with no discount applies nothing');
// NAAC (RA 10699) is a discount only: no VAT removed (see naac-stays-vatable.test.ts).
assert.equal(lineMoney(sc({ discountType: 'naac' })).vatExemption, 0);

// --- a filed line keeps what was filed --------------------------------------
// Sales rung up before this fix stored no VAT removal; reprinting one must show
// what the customer actually paid, not recompute it.
assert.deepEqual(
  lineMoney(sc({ taxType: 'VAT_EXEMPT', vatExemption: 0 })),
  { gross: 112, vatExemption: 0, discount: 22.4, net: 89.6 },
);
assert.equal(lineMoney(sc({ taxType: 'VAT_EXEMPT', vatExemption: 12 })).net, 80);

// --- cart totals carry no float noise ---------------------------------------
{
  const cart = [sc({ price: 100 }), sc({ price: 100 })];
  assert.equal(cartTotal(cart), 142.86, 'a cashier tendering 142.86 must be enough');
  assert.equal(cartTotal([sc(), { price: 50, quantity: 2 }]), 180);
}

// --- line rows add up to the header -----------------------------------------
{
  const cart = [sc(), sc({ price: 100 }), { price: 10.05, quantity: 1, discount: 10 }];
  const total = cartTotal(cart);
  const out = allocateLineTotals(
    cart.map((c) => ({
      price: c.price, quantity: c.quantity,
      discountPercent: c.discount, vatExemption: lineMoney(c).vatExemption,
    })),
    total,
  );
  assert.equal(out.reduce((a, l) => a + toCents(l.lineTotal), 0), toCents(total));
  assert.deepEqual(out[0], { lineTotal: 80, discountAmount: 20 }, 'discount excludes the VAT removed');
  assert.deepEqual(out[1], { lineTotal: 71.43, discountAmount: 17.86 });
}

console.log('✓ statutory discount is computed on the VAT-exclusive price');

// --- readings: everything rung up, less discount, less VAT removed ----------
{
  const { gross, net } = readingTotals({ sales: 80, discounts: 20, voids: 0, returns: 0, vatExemption: 12 });
  assert.deepEqual({ gross, net }, { gross: 112, net: 80 });
  assert.equal(gross - 20 - 12, net, 'Z-reading: gross − discount − VAT adjustment = net');
}

console.log('✓ readings foot with the VAT adjustment');
