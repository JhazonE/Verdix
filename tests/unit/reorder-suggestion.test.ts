import assert from 'node:assert/strict';
import { suggestOrderQuantity } from '../../lib/reorder-suggestion';

// Suggested PO quantity = units sold since the last delivery + reorder point,
// both in BASE units, expressed in the line's selling unit and rounded UP to a
// whole number (the wand never fills decimals; a user may still type them).

// Piece line: sold + reorder point, as-is.
assert.equal(suggestOrderQuantity({ soldBase: 12, reorderPointBase: 10, factor: 1 }), 22);

// The DECIMAL column arrives as a string like "10.000": no trailing decimals.
assert.equal(suggestOrderQuantity({ soldBase: '12.000', reorderPointBase: '10.000', factor: 1 }), 22);

// Fractional sales (weighed goods) round UP, never down: ordering 22 when 22.5
// is needed would leave the shelf short.
assert.equal(suggestOrderQuantity({ soldBase: 12.5, reorderPointBase: 10, factor: 1 }), 23);

// Case line (60 pieces): 70 pieces needed is 2 cases, not 1.1667.
assert.equal(suggestOrderQuantity({ soldBase: 50, reorderPointBase: 20, factor: 60 }), 2);
// Exactly a whole number of cases stays exact.
assert.equal(suggestOrderQuantity({ soldBase: 100, reorderPointBase: 20, factor: 60 }), 2);

// No reorder point: sales alone still produce a suggestion.
assert.equal(suggestOrderQuantity({ soldBase: 7, reorderPointBase: null, factor: 1 }), 7);
// No sales: the reorder point alone (the old behaviour).
assert.equal(suggestOrderQuantity({ soldBase: 0, reorderPointBase: 10, factor: 1 }), 10);

// Returns outnumbering sales net negative: never suggest less than the
// reorder point, and never a negative quantity.
assert.equal(suggestOrderQuantity({ soldBase: -5, reorderPointBase: 10, factor: 1 }), 10);
assert.equal(suggestOrderQuantity({ soldBase: -5, reorderPointBase: 0, factor: 1 }), 0);

// Nothing sold, no reorder point: nothing to suggest.
assert.equal(suggestOrderQuantity({ soldBase: 0, reorderPointBase: 0, factor: 1 }), 0);

// A missing or invalid factor means the base unit.
assert.equal(suggestOrderQuantity({ soldBase: 3, reorderPointBase: 2, factor: undefined }), 5);
assert.equal(suggestOrderQuantity({ soldBase: 3, reorderPointBase: 2, factor: 0 }), 5);

// Float noise must not bump a whole result up a unit: 0.1 + 0.2 pieces over a
// factor that divides exactly.
assert.equal(suggestOrderQuantity({ soldBase: 0.1 + 0.2, reorderPointBase: 2.7, factor: 1 }), 3);

console.log('✓ reorder-suggestion');
