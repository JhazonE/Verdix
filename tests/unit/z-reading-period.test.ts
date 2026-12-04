import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptGenerator } from '../../lib/receipt-generator';
import { ZReadingGenerator } from '../../lib/z-reading-generator';
import { ZReadingPreview } from '../../app/(app)/sales/z-reading/z-reading-preview';

// A Z-reading's sales block is accumulated: "Present Sales" is everything this
// terminal has ever read up to now (previous readings + this one), not the
// day's figure printed a second time. And the period starts where the last
// reading ended — it used to print a hardcoded 9:00 AM.

const decode = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

const base: any = {
  id: 'Z-000002',
  reportDate: new Date('2026-08-11T18:00:00'),
  intervalStartDate: new Date('2026-08-10T21:15:00'),
  netSales: 1000,
  previousReading: 5000,
  vatSales: 892.86, vatAmount: 107.14, vatExempt: 0, zeroRated: 0, nonVat: 0,
  grossSales: 1000, discounts: 0, returns: 0, voidAmount: 0, vatAdjustment: 0,
  paymentMethods: [{ name: 'CASH', amount: 1000 }],
  startingCash: 0,
  discountSummary: [],
};

const renderers: Array<[string, (data: any) => string]> = [
  ['receipt-generator', (d) => decode(new ReceiptGenerator().generateZReadingReceipt(d, null))],
  ['z-reading-generator', (d) => decode(new ZReadingGenerator().generate(d, null))],
  ['on-screen preview', (d) =>
    renderToStaticMarkup(React.createElement(ZReadingPreview, { data: d, printerFormat: '58mm', businessSettings: null }))
      // One "label value" line per row, comparable with the printed slips.
      .replace(/<\/span><span>/g, ' ')
      .replace(/<\/div>/g, '\n')
      .replace(/<[^>]+>/g, '')],
];

for (const [name, render] of renderers) {
  const out = render(base);
  assert.match(out, /Present Sales:\s+6,000\.00/, `${name}: Present Sales is the accumulated total`);
  assert.match(out, /Previous Sales:\s+5,000\.00/, `${name}: Previous Sales`);
  assert.match(out, /Sales for the Day:\s+1,000\.00/, `${name}: Sales for the Day`);
  assert.match(out, /Start:\s+08\/10\/26 9:15 PM/, `${name}: the period starts where the last reading ended`);

  const unknown = render({ ...base, intervalStartDate: null });
  assert.match(unknown, /Start:\s+N\/A/, `${name}: an unknown start is not invented`);
  assert.doesNotMatch(unknown, /9:00 AM/, `${name}: no hardcoded opening hour`);
}

console.log('✓ z-reading-period');
