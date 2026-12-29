import assert from 'node:assert/strict';
import { normalizeRfid, rfidError } from '../../lib/user-rfid';
import { canApprove } from '../../lib/approver-permission';

// ── what the reader typed becomes one stored form ──
assert.equal(normalizeRfid(' 0012345678\r\n'), '0012345678', 'keeps leading zeros, drops the line ending');
assert.equal(normalizeRfid('04a1b2c3'), '04A1B2C3', 'hex readers differ in letter case');
assert.equal(normalizeRfid('   '), null, 'blank means no card');
assert.equal(normalizeRfid(undefined), null);
assert.equal(normalizeRfid(12345678), null, 'only strings are card numbers');

// ── what may be registered ──
assert.equal(rfidError('0012345678'), null);
assert.ok(rfidError('12345'), 'too short: easy to guess');
assert.ok(rfidError('1'.repeat(101)), 'longer than the column');
assert.ok(rfidError('1234 5678'), 'spaces inside are a misread');

// ── who may approve: same rule for a password and a card ──
assert.equal(canApprove('Admin', []), true);
assert.equal(canApprove('manager', []), true);
assert.equal(canApprove('Supervisor', ['edit_price']), true);
assert.equal(canApprove('Cashier', ['access_pos']), false);
assert.equal(canApprove(null, []), false);

console.log('✓ user-rfid');
