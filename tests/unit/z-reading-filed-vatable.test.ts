import assert from 'node:assert/strict';
import { filedVatableSales } from '../../lib/z-reading-filed';

// A filed Z-reading reprinted "VATABLE SALES : 0.00" beside a real VAT amount.
// The INSERT writes `vatable_sales`; `vat_sales` is a legacy column left at its
// default, and the reprint read the legacy one.

assert.equal(filedVatableSales({ vatable_sales: '40.93', vat_sales: '0.00' }), 40.93,
  'reads the column the Z-reading INSERT writes');
assert.equal(filedVatableSales({ vatable_sales: '0.00', vat_sales: '0.00' }), 0,
  'a reading with no VATable sales stays at zero');
assert.equal(filedVatableSales({ vatable_sales: null, vat_sales: '12.50' }), 12.5,
  'a row filed before vatable_sales existed falls back to the legacy column');

console.log('✓ z-reading-filed-vatable: 3 passed');
