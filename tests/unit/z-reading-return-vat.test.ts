import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptGenerator } from '../../lib/receipt-generator';
import { ZReadingGenerator } from '../../lib/z-reading-generator';
import { ZReadingPreview } from '../../app/(app)/sales/z-reading/z-reading-preview';

// "VAT ADJ. ON RETURN" printed a literal 0.00 whatever was returned. It is the
// VAT reversed by the period's returns. The refund itself is already under
// "Less Return", so this figure must NOT also enter "Less VAT Adjustment".

const decode = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

const base: any = {
  id: 'Z-000002',
  reportDate: new Date('2026-08-11T18:00:00'),
  netSales: 888, previousReading: 0,
  vatSales: 800, vatAmount: 96, vatExempt: 0, zeroRated: 0, nonVat: 0,
  grossSales: 1032, discounts: 20, returns: 112, voidAmount: 0,
  vatAdjustment: 12, vatOnReturns: 10.71,
  paymentMethods: [], startingCash: 0, discountSummary: [],
};

const renderers: Array<[string, (data: any) => string]> = [
  ['receipt-generator', (d) => decode(new ReceiptGenerator().generateZReadingReceipt(d, null))],
  ['z-reading-generator', (d) => decode(new ZReadingGenerator().generate(d, null))],
  ['on-screen preview', (d) =>
    renderToStaticMarkup(React.createElement(ZReadingPreview, { data: d, printerFormat: '58mm', businessSettings: null }))
      .replace(/<\/span><span>/g, ' ')
      .replace(/<\/div>/g, '\n')
      .replace(/<[^>]+>/g, '')],
];

for (const [name, render] of renderers) {
  const out = render(base);
  assert.match(out, /VAT ADJ\. ON SC\/PWD :\s+12\.00/, `${name}: SC/PWD adjustment`);
  assert.match(out, /VAT ADJ\. ON RETURN :\s+10\.71/, `${name}: VAT on returns`);
  assert.match(out, /Total VAT Adj\. :\s+22\.71/, `${name}: total of both`);
  assert.match(out, /Less VAT Adjustment:\s+12\.00/, `${name}: gross-to-net takes only the SC/PWD removal`);

  // Readings filed before the figure was recorded.
  assert.match(render({ ...base, vatOnReturns: undefined }), /VAT ADJ\. ON RETURN :\s+0\.00/, `${name}: absent reads 0.00`);
}

console.log('✓ z-reading-return-vat');
