import assert from 'node:assert/strict';
import { largeInvoicePageRule, largeInvoicePaperSize } from '../../lib/large-invoice-options';

// The Large Invoice prints on 9.5 x 5.5in continuous stock or on Letter, chosen
// in POS Setup. A store that never chose (NULL, a row from before the column)
// keeps the continuous form it always printed on.

for (const value of [null, undefined, '', 'a4', 1, 'CONTINUOUS']) {
  assert.equal(largeInvoicePaperSize(value), 'continuous', `falls back for ${JSON.stringify(value)}`);
}
assert.equal(largeInvoicePaperSize('letter'), 'letter');
assert.equal(largeInvoicePaperSize('continuous'), 'continuous');

// Continuous: 9.5in wide less 0.75in tractor strips each side = the 8in body,
// and no top/bottom margin so the 5.5in form is not shortened.
assert.equal(largeInvoicePageRule(null), '@page { size: 9.5in 5.5in; margin: 0 0.75in; }');
// Letter: 8.5in less 0.25in each side = the same 8in body.
assert.equal(largeInvoicePageRule('letter'), '@page { size: letter; margin: 0.25in 0.25in; }');

console.log('✓ large-invoice-paper-size');
