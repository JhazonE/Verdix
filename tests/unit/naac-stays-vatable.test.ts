import assert from 'node:assert/strict';
import { resolveEffectiveTaxType } from '../../lib/tax-utils';
import { lineMoney } from '../../lib/line-money';

// RA 10699 gives National Athletes and Coaches a 20% discount but NO VAT
// exemption. An NAAC line was filed VAT_EXEMPT while its VAT was never removed,
// so the receipt showed the whole VAT-inclusive amount as VAT-exempt sales and
// no output VAT at all.

assert.equal(resolveEffectiveTaxType('VAT', 'naac', 20), 'VAT', 'NAAC keeps the product\'s VAT');
assert.equal(resolveEffectiveTaxType('NON_VAT', 'naac', 20), 'NON_VAT', 'and any other tax type too');
assert.equal(resolveEffectiveTaxType('VAT', 'naac', 20, 'NON_VAT'), 'NON_VAT', 'a non-VAT store still sells non-VAT');

// The money: 20% off the VAT-inclusive price, VAT still inside what is paid.
assert.deepEqual(
  lineMoney({ price: 112, quantity: 1, discount: 20, discountType: 'naac', taxType: 'VAT' }),
  { gross: 112, vatExemption: 0, discount: 22.4, net: 89.6 },
);

// The VAT-exempt statutory discounts are unchanged.
for (const type of ['senior', 'pwd', 'solo_parent']) {
  assert.equal(resolveEffectiveTaxType('VAT', type, 20), 'VAT_EXEMPT', type);
}

console.log('✓ naac-stays-vatable: 7 passed');
