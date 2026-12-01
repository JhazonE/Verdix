// The X-reading used to show only lump DEPOSIT / WITHDRAWAL totals, so a
// supervisor could not tell which pickups made up a figure, when, or why. The
// printed report now lists each pickup/deposit under the totals — and prints
// nothing extra on a shift that had none.
import assert from 'node:assert/strict';
import { XReadingGenerator } from '../../lib/x-reading-generator';

const decode = (b: Uint8Array) => Buffer.from(b).toString('latin1');

const base: any = {
  reportDate: new Date('2026-12-01T18:00:00'),
  paymentMethods: [{ name: 'CASH', amount: 5000 }],
  cashierName: 'Ana', shiftStart: new Date('2026-12-01T08:00:00'), shiftEnd: null,
  startingCash: 1000, cashInDrawer: 3500, cashDenominations: [],
  cashDeposit: 500, cashPickup: 3000,
};

const withTransfers = decode(new XReadingGenerator().generate({
  ...base,
  cashTransfers: [
    { time: '2026-12-01T10:15:00', type: 'deposit', amount: 500, reason: 'Change fund', userName: 'Ben' },
    { time: '2026-12-01T14:30:00', type: 'pickup', amount: 3000, reason: 'Midday pickup to safe', userName: 'Carla' },
  ],
}));

assert.ok(withTransfers.includes('CASH PICKUP / DEPOSIT DETAILS'), 'details heading should print');
assert.ok(/10:15 AM DEPOSIT\s+500\.00/.test(withTransfers), 'deposit line should print with time and amount');
assert.ok(/2:30 PM PICKUP\s+-3,000\.00/.test(withTransfers), 'pickup line should print as a deduction');
// Whitespace-normalised: a note longer than the paper wraps onto a second line.
const flat = withTransfers.replace(/\s+/g, ' ');
assert.ok(flat.includes('Change fund - by Ben'), 'deposit reason and user should print');
assert.ok(flat.includes('Midday pickup to safe - by Carla'), 'pickup reason and user should print');
// The details sit between the totals and the summary.
assert.ok(
  withTransfers.indexOf('WITHDRAWAL') < withTransfers.indexOf('CASH PICKUP / DEPOSIT DETAILS') &&
  withTransfers.indexOf('CASH PICKUP / DEPOSIT DETAILS') < withTransfers.indexOf('TRANSACTION SUMMARY'),
  'details should print after the totals and before the transaction summary',
);

// A long reason wraps instead of running off the 32-char paper.
const longReason = decode(new XReadingGenerator().generate({
  ...base,
  cashTransfers: [{ time: '2026-12-01T10:15:00', type: 'pickup', amount: 1, reason: 'A very long explanation of exactly why this cash left the drawer today' }],
}));
for (const line of longReason.split('\n').filter(l => l.startsWith('  ') && /drawer|explanation/.test(l))) {
  assert.ok(line.replace(/\r$/, '').length <= 32, `wrapped reason line too wide: "${line}"`);
}
assert.ok(longReason.includes('drawer today'), 'the end of a long reason must still print');

const without = decode(new XReadingGenerator().generate({ ...base, cashTransfers: [] }));
assert.ok(!without.includes('CASH PICKUP / DEPOSIT DETAILS'), 'no details heading on a shift with no transfers');

console.log('✓ x-reading-cash-transfer-details: each pickup/deposit is itemised on the printed X-reading');
