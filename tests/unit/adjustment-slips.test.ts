import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VoidSlipGenerator } from '../../lib/void-slip-generator';
import { CreditSlipGenerator } from '../../lib/credit-slip-generator';
import { ExchangeSlipGenerator } from '../../lib/exchange-slip-generator';
import { escposToText } from '../../lib/ejournal/escpos-text';
import { CreditSlipView } from '../../app/(app)/pos/credit-slip/CreditSlipView';
import { ExchangeSlipView } from '../../app/(app)/pos/return-sales/ExchangeSlipView';

// BIR sales adjustment documents: each names the invoice it adjusts and the
// terminal that issued it, on paper and in the browser-print view.

// Server-style JSX in the views needs React in scope under tsx.
(globalThis as any).React = React;

const settings: any = {
  businessName: 'Slip Store', tin: '111-222-333-000', minNumber: 'MIN-GENERAL',
  serialNumber: 'SN-GENERAL', vatRegistration: 'NON_VAT', paperSize: '80mm',
};
const terminal = {
  terminalMin: 'MIN-T9', terminalSerialNumber: 'SN-T9',
  terminalAccreditationNo: 'ACCR-T9', terminalPermitNo: 'PTU-T9',
};
const item = { name: 'Soap', quantity: 1, price: 50, total: 50 };
const credit = {
  creditSlipId: 'MC-000007', originalSiNumber: '42', originalSoNumber: 'SO-9001',
  customerName: 'Walk-in', date: '2026-12-03T10:00:00.000Z', expiryDate: '2027-01-02T10:00:00.000Z',
  cashierName: 'Ana', items: [item], totalAmount: 50, ...terminal,
};
const exchange = {
  mcNumber: 'MC-000008', siNumber: '000044', originalSiNumber: '43',
  date: '2026-12-03T10:00:00.000Z', cashierName: 'Ana', customerName: 'Walk-in',
  returnedItem: item, newItem: item, balance: 0, ...terminal,
};

const paper = (bytes: Uint8Array) => escposToText(bytes, 48).replace(/[ \t]+/g, ' ');
const screen = (element: React.ReactElement) =>
  renderToStaticMarkup(element).replace(/<!-- -->/g, '').replace(/<[^>]+>/g, '\n');

const documents: Record<string, string> = {
  'printed void slip': paper(new VoidSlipGenerator().generateVoidSlip(
    { siNumber: '41', items: [item], total: 50, date: '2026-12-03', ...terminal }, settings)),
  'printed credit slip': paper(new CreditSlipGenerator().generate({ ...credit, businessSettings: settings })),
  'printed exchange slip': paper(new ExchangeSlipGenerator().generate({ ...exchange, businessSettings: settings })),
  'on-screen credit slip': screen(React.createElement(CreditSlipView, {
    creditDetails: { ...credit, items: [] }, settings,
  })),
  'on-screen exchange slip': screen(React.createElement(ExchangeSlipView, {
    exchangeDetails: exchange, settings,
  })),
};

for (const [name, text] of Object.entries(documents)) {
  const flat = text.replace(/\n+/g, '\n');
  for (const line of [
    'NON-VAT REG TIN: 111-222-333-000', 'MIN: MIN-T9', 'S/N: SN-T9', 'ACCR NO: ACCR-T9', 'PTU NO: PTU-T9',
  ]) assert.ok(flat.includes(line), `${name} prints "${line}":\n${flat}`);
  assert.ok(!flat.includes('MIN-GENERAL'), `${name} prints the issuing terminal's MIN, not the general one`);
}

// The invoice being adjusted.
assert.match(documents['printed void slip'], /SI NO\.: 000041/);
for (const name of ['printed credit slip', 'on-screen credit slip']) {
  assert.match(documents[name], /SI NO\.: 000042/, `${name} names the invoice returned`);
  assert.ok(!documents[name].includes('SO-9001'), `${name} does not offer the order number instead`);
}
for (const name of ['printed exchange slip', 'on-screen exchange slip']) {
  assert.match(documents[name], /Ref SI NO\.: 000043/, `${name} names the invoice adjusted`);
  assert.match(documents[name], /SI NO\.: 000044/, `${name} keeps its own invoice number`);
}

// The thermal printer's code page has no peso sign: "₱12.50" printed, and
// went into the e-journal, as "?12.50". Printed slips show plain amounts.
for (const name of ['printed void slip', 'printed credit slip', 'printed exchange slip']) {
  assert.ok(!documents[name].includes('?'), `${name} has no unprintable character:\n${documents[name]}`);
}
assert.match(documents['printed credit slip'], /TOTAL CREDIT: 50\.00/);

// A terminal with nothing configured falls back to the general settings.
const bare = paper(new ExchangeSlipGenerator().generate({
  ...exchange, terminalMin: '', terminalSerialNumber: '', terminalAccreditationNo: '', terminalPermitNo: '',
  businessSettings: { ...settings, vatRegistration: 'VAT' },
}));
assert.ok(bare.includes('MIN: MIN-GENERAL') && bare.includes('S/N: SN-GENERAL'));
assert.ok(bare.includes('VAT REG TIN: 111-222-333-000') && !bare.includes('NON-VAT'));
assert.ok(!bare.includes('ACCR NO') && !bare.includes('PTU NO'));

console.log('✓ adjustment slips name the invoice and the issuing terminal');
