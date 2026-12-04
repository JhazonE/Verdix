import assert from 'node:assert/strict';
import { diffChanges } from '../../lib/audit-changes';

// The audit trail keeps old and new values. Only real changes count: the row
// comes back from MySQL as 1/0, '5.00' and parsed JSON, the form sends
// true/false, 5 and arrays.

assert.equal(diffChanges(
  { enableX: 1, markup: '5.00', tin: null, order: ['a', 'b'], name: 'Store' },
  { enableX: true, markup: 5, tin: '', order: '["a","b"]', name: 'Store' },
), null);

assert.deepEqual(diffChanges(
  { name: 'Old Store', enableX: 0, markup: '5.00', tin: '000' },
  { name: 'New Store', enableX: true, markup: 7.5, tin: '000' },
), {
  name: { old: 'Old Store', new: 'New Store' },
  enableX: { old: 0, new: true },
  markup: { old: '5.00', new: 7.5 },
});

// A secret changing is recorded; its value never is.
assert.deepEqual(diffChanges(
  { voidAuthPassword: 'before-secret', apiToken: 'a' },
  { voidAuthPassword: 'after-secret', apiToken: 'a' },
), { voidAuthPassword: { old: '(hidden)', new: '(hidden)' } });

// A key the caller did not send is not a change.
assert.equal(diffChanges({ a: 1, b: 2 }, { a: 1 }), null);
assert.equal(diffChanges({ a: 1 }, { a: undefined }), null);

console.log('✓ audit changes keep old and new values, never secrets');
