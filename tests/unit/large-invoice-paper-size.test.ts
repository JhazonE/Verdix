import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { largeInvoiceLayout, largeInvoicePaperSize, largeInvoicePreviewGeometry } from '../../lib/large-invoice-options';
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

// Defaults: continuous has no left margin (the LX-310 already starts ~0.3in in
// from the paper's edge, and cut off everything past ~8.5in when the 8in invoice
// was pushed 0.75in right). The rest of the 9.5in is left beside it, and no
// top/bottom margin so the 5.5in form is not shortened.
for (const settings of [null, {}, { largeInvoicePaperSize: 'continuous', largeInvoiceMarginLeft: null, largeInvoiceMarginRight: '' }]) {
  const layout = largeInvoiceLayout(settings);
  assert.equal(layout.pageRule, '@page { size: 9.5in 5.5in; margin: 0 1.5in 0 0in; }');
  assert.equal(layout.widthIn, 8);
  assert.equal(layout.marginLeftIn, 0);
}
// 0 / 0 typed in (the printer's own margins are 0) is the same thing: the
// invoice never stretches past 8in to fill the page, which no 80-column
// dot-matrix head could print.
for (const zero of [0, '0', '0.00']) {
  const layout = largeInvoiceLayout({ largeInvoiceMarginLeft: zero, largeInvoiceMarginRight: zero });
  assert.equal(layout.widthIn, 8, `width for ${JSON.stringify(zero)}`);
  assert.equal(layout.pageRule, '@page { size: 9.5in 5.5in; margin: 0 1.5in 0 0in; }');
}
// Letter at 0 / 0 is capped the same way rather than run to 8.5in.
assert.equal(largeInvoiceLayout({ largeInvoicePaperSize: 'letter', largeInvoiceMarginLeft: 0, largeInvoiceMarginRight: 0 }).widthIn, 8);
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
// Left only moves the invoice; it keeps its 8in and the right margin takes up
// the rest of the page (rounded, so no 1.2000000000000002in ever reaches CSS).
const moved = largeInvoiceLayout({ largeInvoiceMarginLeft: '0.3' });
assert.equal(moved.widthIn, 8);
assert.equal(moved.pageRule, '@page { size: 9.5in 5.5in; margin: 0 1.2in 0 0.3in; }');
// Right only narrows once it eats into the 8in: 1.25in still leaves 8.25in, so
// nothing changes; 2in leaves 7.5in.
assert.equal(largeInvoiceLayout({ largeInvoiceMarginRight: 1.25 }).widthIn, 8);
assert.equal(largeInvoiceLayout({ largeInvoiceMarginRight: 2 }).widthIn, 7.5);

// Nonsense never produces a broken page: unparseable, negative, absurd, or
// margins that squeeze the invoice below the narrowest layout all fall back.
for (const bad of [{ largeInvoiceMarginLeft: 'abc' }, { largeInvoiceMarginLeft: -1 }, { largeInvoiceMarginRight: 9 }]) {
  assert.equal(largeInvoiceLayout(bad).widthIn, 8, `ignored ${JSON.stringify(bad)}`);
}
const squeezed = largeInvoiceLayout({ largeInvoiceMarginLeft: 3, largeInvoiceMarginRight: 3 });
assert.equal(squeezed.widthIn, 8, 'margins that leave under 5in reset to the paper default');
assert.equal(squeezed.marginLeftIn, 0);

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

// The preview draws the invoice on the paper where it prints. On continuous
// stock the LX-310's column 1 is ~0.3in in from the edge and its head reaches
// 8in from there; the default (0 / 0) prints all 8in, starting at 0.3in.
const preview = (settings: any, heightIn = 4) => largeInvoicePreviewGeometry(largeInvoiceLayout(settings), heightIn);
const fits = preview(null);
assert.equal(fits.invoiceLeftIn, 0.3);
assert.equal(fits.visibleWidthIn, 8);
assert.equal(fits.clippedIn, 0);
assert.equal(fits.pages, 1);
// The old 0.75in left margin is what cut the Amount column off: the preview
// shows that last 0.75in as not printed, instead of a clean sheet.
const cut = preview({ largeInvoiceMarginLeft: 0.75, largeInvoiceMarginRight: 0.75 });
assert.equal(cut.invoiceLeftIn, 1.05);
assert.equal(cut.visibleWidthIn, 7.25);
assert.equal(cut.clippedIn, 0.75);
// Pages: continuous has no top/bottom margin, so 5.5in per form; exactly one
// form's worth is still one page, a little over is two.
assert.equal(preview(null, 5.5).pages, 1);
assert.equal(preview(null, 5.6).pages, 2);
assert.equal(preview(null, 11.2).pages, 3);
// Letter: a page printer prints where the page says — no offset, nothing cut —
// and each page holds 11in less 0.25in top and bottom.
const letterPreview = preview({ largeInvoicePaperSize: 'letter' }, 10.5);
assert.deepEqual(letterPreview, { pages: 1, pageBodyHeightIn: 10.5, invoiceLeftIn: 0.25, visibleWidthIn: 8, clippedIn: 0 });
assert.equal(preview({ largeInvoicePaperSize: 'letter' }, 10.6).pages, 2);

console.log('✓ large-invoice-paper-size');
