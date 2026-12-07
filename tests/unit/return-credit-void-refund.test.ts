import assert from 'node:assert/strict';
import { calculateVoidRefund, withoutReturnCredit, RETURN_CREDIT_PAYMENT_TYPE } from '../../lib/void-refund';

// A Merchandise Credit return on a charge invoice is applied like a payment
// (amount_paid up, an allocation, a customer_payments row of type
// 'Merchandise Credit'). It is NOT money the customer handed over: if the sale
// is then voided, the whole invoice — returned goods included — is cancelled,
// so the return credit must not come back as account credit a second time.

// Charge 300, return 100 applied: amount_paid 100, one 'Merchandise Credit' allocation.
const afterReturn = withoutReturnCredit(100, [
  { paymentId: 'p1', amount: 100, paymentType: RETURN_CREDIT_PAYMENT_TYPE },
]);
assert.equal(afterReturn.amountPaid, 0, 'the return credit is taken out of amount_paid');
assert.deepEqual(afterReturn.allocations, [], 'and out of the allocations');
assert.equal(
  calculateVoidRefund({ invoiceTotal: 300, amountPaid: afterReturn.amountPaid, allocations: afterReturn.allocations }).shouldRefund,
  false,
  'voiding a charge sale that only had a return applied refunds nothing',
);
// ...which is what happened before: the same row read as real money PLUS spent credit.
assert.equal(
  calculateVoidRefund({ invoiceTotal: 300, amountPaid: 100, allocations: [{ paymentId: 'p1', amount: 100 }] }).totalCreditRestored,
  100,
  'without the filter the void would have credited the return back',
);

// Real money alongside a return credit: only the real money is refunded.
const mixed = withoutReturnCredit(250, [
  { paymentId: 'p1', amount: 100, paymentType: 'Merchandise Credit' },
  { paymentId: 'p2', amount: 150, paymentType: 'Cash' },
]);
assert.equal(mixed.amountPaid, 150);
assert.deepEqual(mixed.allocations, [{ paymentId: 'p2', amount: 150 }]);
assert.equal(
  calculateVoidRefund({ invoiceTotal: 300, amountPaid: mixed.amountPaid, allocations: mixed.allocations }).totalCreditRestored,
  150,
);

// No return credit: nothing changes. Type match ignores case; unknown type is real money.
assert.deepEqual(withoutReturnCredit(80, [{ paymentId: 'p', amount: 80, paymentType: 'GCash' }]),
  { amountPaid: 80, allocations: [{ paymentId: 'p', amount: 80 }] });
assert.equal(withoutReturnCredit(100, [{ paymentId: 'p', amount: 100, paymentType: 'merchandise credit' }]).amountPaid, 0);
assert.equal(withoutReturnCredit(null, []).amountPaid, 0);
assert.equal(withoutReturnCredit(100, [{ paymentId: 'p', amount: 100 }]).amountPaid, 100, 'untyped allocation stays real money');

console.log('✓ return-credit-void-refund');
