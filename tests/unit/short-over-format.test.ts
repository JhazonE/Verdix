import assert from 'node:assert/strict';
import { formatShortOver } from '../../lib/short-over';

// The X-reading's SHORT/OVER printed a balanced drawer as "0.00-" on screen and
// "0.00+" on paper. A drawer that balances is neither short nor over.

assert.equal(formatShortOver(0), '0.00');
assert.equal(formatShortOver(-0), '0.00');
assert.equal(formatShortOver(0.004), '0.00', 'under half a centavo rounds to balanced');
assert.equal(formatShortOver(undefined), '0.00');
assert.equal(formatShortOver(12.5), '12.50+', 'over');
assert.equal(formatShortOver(-192.14), '192.14-', 'short');

console.log('✓ short-over-format: 6 passed');
