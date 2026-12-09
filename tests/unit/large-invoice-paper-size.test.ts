import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { largeInvoiceLayout, largeInvoicePaperSize } from '../../lib/large-invoice-options';
import { LargeInvoiceView } from '../../app/(app)/pos/receipt/LargeInvoiceView';

// The Large Invoice prints on 9.5 x 5.5in continuous stock or on Letter, chosen
// in POS Setup, and its left/right page margins can be moved to match where the
// printer really prints. A store that never chose anything (NULL, a row from
// before the columns) keeps exactly the layout it always printed.

for (const value of [null, undefined, '', 'a4', 1, 'CONTINUOUS']) {
  assert.equal(largeInvoicePaperSize(value), 'continuous', `falls back for ${JSON.stringify(value)}`);
}
assert.equal(largeInvoicePaperSize('letter'), 'letter');
assert.equal(largeInvoicePaperSize('continuous'), 'continuous');

// Defaults: continuous is 9.5in less 0.75in tractor strips each side = 8in, and
// no top/bottom margin so the 5.5in form is not shortened.
for (const settings of [null, {}, { largeInvoicePaperSize: 'continuous', largeInvoiceMarginLeft: null, largeInvoiceMarginRight: '' }]) {
  const layout = largeInvoiceLayout(settings);
  assert.equal(layout.pageRule, '@page { size: 9.5in 5.5in; margin: 0 0.75in 0 0.75in; }');
  assert.equal(layout.widthIn, 8);
}
// Letter: 8.5in less 0.25in each side = the same 8in body.
const letter = largeInvoiceLayout({ largeInvoicePaperSize: 'letter' });
assert.equal(letter.pageRule, '@page { size: letter; margin: 0.25in 0.25in 0.25in 0.25in; }');
assert.equal(letter.widthIn, 8);

// Margins move the invoice: a right margin of 1.5in on continuous stock leaves
// 9.5 - 0.5 - 1.5 = 7.5in, starting 0.5in from the left. MySQL returns DECIMAL
// as a string and the form holds typed text, so both must work.
for (const [left, right] of [[0.5, 1.5], ['0.50', '1.50'], ['0.5', 1.5]] as const) {
  const layout = largeInvoiceLayout({ largeInvoiceMarginLeft: left, largeInvoiceMarginRight: right });
  assert.equal(layout.widthIn, 7.5, `width for ${left}/${right}`);
  assert.equal(layout.pageRule, '@page { size: 9.5in 5.5in; margin: 0 1.5in 0 0.5in; }');
}
// One side set, the other blank: the blank one keeps the paper's default.
assert.equal(largeInvoiceLayout({ largeInvoiceMarginLeft: '0.25' }).widthIn, 8.5);
assert.equal(largeInvoiceLayout({ largeInvoiceMarginRight: 1.25 }).widthIn, 7.5);

// Nonsense never produces a broken page: unparseable, negative, absurd, or
// margins that squeeze the invoice below the narrowest layout all fall back.
for (const bad of [{ largeInvoiceMarginLeft: 'abc' }, { largeInvoiceMarginLeft: -1 }, { largeInvoiceMarginRight: 9 }]) {
  assert.equal(largeInvoiceLayout(bad).widthIn, 8, `ignored ${JSON.stringify(bad)}`);
}
const squeezed = largeInvoiceLayout({ largeInvoiceMarginLeft: 3, largeInvoiceMarginRight: 3 });
assert.equal(squeezed.widthIn, 8, 'margins that leave under 5in reset to the paper default');

// The invoice itself is laid out at that width.
const sale: any = {
  items: [{ name: 'Soap', price: 112, quantity: 1, discount: 0 }],
  customer: null, totalDue: 112, change: 0, paymentMethod: 'CASH', payments: [{ method: 'CASH', amount: 112 }],
  siNumber: '000001', amountTendered: 112, transactionDate: new Date('2026-12-09T10:00:00'),
};
const widthOf = (settings: any) => /width:([\d.]+)in/.exec(
  renderToStaticMarkup(React.createElement(LargeInvoiceView, { saleDetails: sale, settings })),
)?.[1];
assert.equal(widthOf(null), '8');
assert.equal(widthOf({ largeInvoiceMarginLeft: 0.5, largeInvoiceMarginRight: 1.5 }), '7.5');

console.log('✓ large-invoice-paper-size');
