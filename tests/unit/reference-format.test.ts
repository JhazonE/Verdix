import assert from 'node:assert/strict';
import { formatReference, nextPurchaseOrderNumber, parseReference } from '../../lib/reference-format';

assert.equal(formatReference('INV-', 1032), 'INV-001032');
assert.equal(parseReference('INV-', 'INV-001032'), 1032);
assert.equal(parseReference('INV-', ' inv-1032 '), 1032);
assert.equal(parseReference('INV-', '1032'), 1032, 'bare digits are accepted');
assert.equal(parseReference('INV-', 'SO-001032'), null, "another series' prefix is refused");
assert.equal(parseReference('INV-', ''), null);
assert.equal(parseReference('', null), null, 'an empty counter is unknown, not 0');

assert.equal(nextPurchaseOrderNumber(409610, 1000, new Set([409610])), 409611, 'continues from the latest PO');
assert.equal(nextPurchaseOrderNumber(409610, 499999, new Set([409610])), 500000, 'a higher number set in Settings wins');
assert.equal(nextPurchaseOrderNumber(5, 0, new Set([5, 6, 7])), 8, 'skips numbers already taken');

console.log('✅ reference-format.test.ts passed');
