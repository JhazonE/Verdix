import assert from 'node:assert/strict';
import { isReadingSaveOnly, isShiftSettlementOn } from '../../lib/pos/cash-count-settings';

// Settlement: visible unless explicitly turned off.
for (const v of [undefined, null, 1, true]) assert.equal(isShiftSettlementOn(v), true);
for (const v of [0, false]) assert.equal(isShiftSettlementOn(v), false);

// Save-only: off unless explicitly turned on.
for (const v of [undefined, null, 0, false]) assert.equal(isReadingSaveOnly(v), false);
for (const v of [1, true]) assert.equal(isReadingSaveOnly(v), true);

console.log('✓ cash-count-settings');
