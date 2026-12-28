import assert from 'node:assert/strict';
import { servicePriceSummary } from '../../lib/service-price-summary';

assert.equal(servicePriceSummary(undefined, 200), null);
assert.equal(servicePriceSummary(0, 200), null);
assert.deepEqual(servicePriceSummary(500, 200), { profit: 300, warning: null });
assert.match(servicePriceSummary(200, 200)!.warning!, /equals cost/);
assert.match(servicePriceSummary(100, 200)!.warning!, /below cost/);
assert.equal(servicePriceSummary(500, undefined)!.profit, 500);
assert.match(servicePriceSummary(500, undefined)!.warning!, /No cost/);
// A typed 0 is a deliberate pure-margin service, not a missing cost.
assert.deepEqual(servicePriceSummary(500, 0), { profit: 500, warning: null });

console.log('✓ service price summary');
