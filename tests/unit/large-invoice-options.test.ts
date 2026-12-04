import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LargeInvoiceView } from '../../app/(app)/pos/receipt/LargeInvoiceView';

// The terminal name on the large-format invoice can be switched off in POS
// Setup. It stays on for a store that has never touched the switch.

const sale: any = {
  items: [{ name: 'Soap', price: 112, quantity: 1, discount: 0 }],
  customer: null,
  totalDue: 112, change: 0, paymentMethod: 'CASH', payments: [{ method: 'CASH', amount: 112 }],
  siNumber: '000001', amountTendered: 112, terminalName: 'COUNTER 1',
  transactionDate: new Date('2026-12-04T10:00:00'),
};

const text = (settings: any) =>
  renderToStaticMarkup(React.createElement(LargeInvoiceView, { saleDetails: sale, settings }))
    .replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// Never configured (no settings, or a row from before the column) prints it.
for (const settings of [null, {}, { largeInvoiceShowTerminal: null }, { largeInvoiceShowTerminal: 1 }, { largeInvoiceShowTerminal: true }]) {
  assert.match(text(settings), /Terminal: COUNTER 1/, `shown for ${JSON.stringify(settings)}`);
}
// MySQL hands "off" back as 0; the form holds false.
for (const settings of [{ largeInvoiceShowTerminal: 0 }, { largeInvoiceShowTerminal: false }]) {
  const out = text(settings);
  assert.doesNotMatch(out, /Terminal|COUNTER 1/, `hidden for ${JSON.stringify(settings)}`);
  assert.match(out, /Reference #: 000001/, 'the rest of the header still prints');
}

console.log('✓ the large invoice terminal switch hides and shows the terminal');
