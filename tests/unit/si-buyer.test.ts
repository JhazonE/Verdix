import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buyerFromCustomer, normalizeBuyer, resolveBuyer } from '../../lib/buyer';
import { ReceiptGenerator } from '../../lib/receipt-generator';
import { ReceiptView } from '../../app/(app)/pos/receipt/ReceiptView';
import { LargeInvoiceView } from '../../app/(app)/pos/receipt/LargeInvoiceView';

// A sales invoice carries the buyer's name, address, TIN and business style.
// With no buyer the rows still print, ruled blank, to be written by hand.

const blank = { name: '', address: '', tin: '', businessStyle: '' };
const acme = { id: 'c1', name: 'ACME Trading', address: 'Main St', billingAddress: 'Billing Rd 5', tin: '123-456-789-000', businessStyle: 'Retail' };

assert.deepEqual(buyerFromCustomer(acme as any), { name: 'ACME Trading', address: 'Billing Rd 5', tin: '123-456-789-000', businessStyle: 'Retail' });
assert.equal(buyerFromCustomer({ ...acme, billingAddress: '' } as any).address, 'Main St');
assert.deepEqual(buyerFromCustomer({ id: 'walk-in', name: 'Walk-in Customer' } as any), blank);
assert.deepEqual(buyerFromCustomer(null), blank);
assert.deepEqual(normalizeBuyer({ name: '  Juan  ', tin: null, address: 7 }), { ...blank, name: 'Juan' });
assert.equal(normalizeBuyer({ tin: 'x'.repeat(80) }).tin.length, 50);
// What was typed for this sale wins over the customer record; a saved sale with
// nothing filed falls back to the record.
assert.equal(resolveBuyer({ buyer: { ...blank, name: 'Typed Buyer' }, customer: acme as any }).name, 'Typed Buyer');
assert.deepEqual(resolveBuyer({ buyer: blank, customer: acme as any }), blank);
assert.equal(resolveBuyer({ customer: acme as any }).tin, '123-456-789-000');

console.log('✓ buyer details resolve');

const sale: any = {
  items: [{ name: 'Soap', price: 112, quantity: 1, discount: 0 }],
  customer: { id: 'walk-in', name: 'Walk-in' },
  totalDue: 112, change: 0, paymentMethod: 'CASH', payments: [{ method: 'CASH', amount: 112 }],
  siNumber: '000001', amountTendered: 112, transactionDate: new Date('2026-12-03T10:00:00'),
};
const filled = { ...sale, buyer: { name: 'ACME Trading', address: 'Billing Rd 5', tin: '123-456-789-000', businessStyle: 'Retail' } };

const html = (View: any, details: any) =>
  renderToStaticMarkup(React.createElement(View, { saleDetails: details, settings: null }))
    .replace(/<!-- -->/g, '').replace(/<\/span><span[^>]*>/g, ' ').replace(/<\/div>/g, '\n').replace(/<[^>]+>/g, '');

const renderers: Array<[string, (d: any) => string]> = [
  ['thermal', (d) => Buffer.from(new ReceiptGenerator().generateReceipt(d, null as any)).toString('latin1')],
  ['on-screen receipt', (d) => html(ReceiptView, d)],
];

for (const [name, render] of renderers) {
  const out = render(filled);
  assert.match(out, /Sold To:\s*ACME Trading/, `${name}: buyer name`);
  assert.match(out, /Address:\s*Billing Rd 5/, `${name}: address`);
  assert.match(out, /TIN:\s*123-456-789-000/, `${name}: TIN`);
  assert.match(out, /Business Style:\s*Retail/, `${name}: business style`);

  const empty = render(sale);
  for (const label of ['Sold To', 'Address', 'TIN', 'Business Style']) {
    assert.match(empty, new RegExp(label + ':[ \\t\\r\\n]*_{6,}'), `${name}: "${label}" still prints, ruled blank`);
  }
  assert.doesNotMatch(empty, /Sold To:\s*Walk-in/, `${name}: a walk-in is not a buyer name`);
}

console.log('✓ receipts carry the buyer rows, blank when unknown');

// The store does not want the buyer rows on the large-format invoice.
for (const details of [filled, sale, { ...sale, customer: acme }]) {
  const out = html(LargeInvoiceView, details);
  assert.match(out, /Reference #:/, 'large invoice: still renders');
  assert.doesNotMatch(out, /Sold To|Business Style|TIN:/, 'large invoice: no buyer rows');
}
// It still names the customer picked from the customer list.
assert.match(html(LargeInvoiceView, { ...sale, customer: acme }), /Bill To:\s*ACME Trading/, 'large invoice: listed customer');
assert.match(html(LargeInvoiceView, filled), /Bill To:\s*Walk-in Customer/, 'large invoice: walk-in');
assert.doesNotMatch(html(LargeInvoiceView, filled), /ACME Trading/, 'large invoice: a typed buyer is not shown');
console.log('✓ the large invoice prints no buyer rows');

// The slip names the customer picked from the customer list near the top, and
// carries the invoice buyer rows below the loyalty statement.
const member = { ...sale, customer: acme, pointsEarned: 5, pointsBalance: 20, cashierName: 'Ana' };
const at = (out: string, pattern: RegExp, label: string) => {
  const index = out.search(pattern);
  assert.notEqual(index, -1, `${label} is printed`);
  return index;
};

for (const [name, render] of renderers) {
  const out = render(member);
  const order = [
    at(out, /SI NO\.:/, `${name}: SI number`),
    at(out, /Customer:\s*ACME Trading/, `${name}: customer from the customer list`),
    at(out, /Cashier:/, `${name}: cashier`),
    at(out, /LOYALTY STATEMENT/, `${name}: loyalty statement`),
    at(out, /Sold To:/, `${name}: invoice buyer`),
    at(out, /Business Style:/, `${name}: last buyer row`),
    at(out, /Shop smart/, `${name}: closing line`),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b), `${name}: slip order`);

  // Without a loyalty statement the buyer rows still sit below the totals.
  const plain = render(sale);
  assert.ok(at(plain, /Sold To:/, `${name}: buyer`) > at(plain, /AMOUNT DUE:/, `${name}: total`), `${name}: buyer below totals`);

  // Walk-ins are named as such, however the till labels them.
  assert.match(plain, /Customer:\s*Walk-in Customer/, `${name}: walk-in`);
  assert.match(render({ ...sale, customer: null }), /Customer:\s*Walk-in Customer/, `${name}: no customer`);

  // A buyer typed at tender does not rename the customer of the sale.
  const typedForWalkIn = render(filled);
  assert.match(typedForWalkIn, /Customer:\s*Walk-in Customer/, `${name}: typed buyer, walk-in sale`);
  assert.match(typedForWalkIn, /Sold To:\s*ACME Trading/, `${name}: typed buyer`);
}

console.log('✓ the slip names the customer on top and the invoice buyer below the loyalty statement');
