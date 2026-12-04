import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { supplierFooterRows } from '../../lib/supplier-footer';
import { ReceiptGenerator } from '../../lib/receipt-generator';
import { ZReadingGenerator } from '../../lib/z-reading-generator';
import { XReadingGenerator } from '../../lib/x-reading-generator';
import { OverallReadingGenerator } from '../../lib/overall-reading-generator';
import { VoidSlipGenerator } from '../../lib/void-slip-generator';
import { CreditSlipGenerator } from '../../lib/credit-slip-generator';
import { ExchangeSlipGenerator } from '../../lib/exchange-slip-generator';
import { ReceiptView } from '../../app/(app)/pos/receipt/ReceiptView';
import { LargeInvoiceView } from '../../app/(app)/pos/receipt/LargeInvoiceView';
import { CreditSlipView } from '../../app/(app)/pos/credit-slip/CreditSlipView';
import { ZReadingPreview } from '../../app/(app)/sales/z-reading/z-reading-preview';
import { XReadingPreview } from '../../app/(app)/sales/x-reading/x-reading-preview';
import { OverallReadingPreview } from '../../app/(app)/sales/overall-reading/overall-reading-preview';

// BIR requires the software supplier's accreditation details at the foot of
// what the system prints. They are typed once in POS Setup.

const supplier = {
  supplierName: 'Sample Soft Corp',
  supplierAddress: '45 Osmena Blvd',
  supplierTin: '111-222-333-000',
  supplierAccreditationNo: 'ACC-777',
  supplierAccreditationDate: '2026-01-15',
};

assert.deepEqual(supplierFooterRows(null), []);
assert.deepEqual(supplierFooterRows({ supplierName: '   ' }), []);
assert.deepEqual(supplierFooterRows(supplier), [
  ['Supplier', 'Sample Soft Corp'],
  ['Address', '45 Osmena Blvd'],
  ['TIN', '111-222-333-000'],
  ['Accred. No.', 'ACC-777'],
  ['Date Issued', '01/15/2026'],
]);
assert.deepEqual(supplierFooterRows({ ...supplier, supplierAccreditationValidUntil: '2031-01-14' }).at(-1), ['Valid Until', '01/14/2031']);
// A half-filled footer prints the missing rows ruled blank.
assert.equal(supplierFooterRows({ supplierName: 'Sample Soft Corp' })[2][1], '______________');

console.log('✓ supplier footer rows');

const business = { businessName: 'Test Store', address: 'Cebu', tin: '000-111-222-000' };
const settingsWith = { ...business, ...supplier };
const when = new Date('2026-12-03T10:00:00');

const sale: any = {
  items: [{ name: 'Soap', price: 112, quantity: 1, discount: 0 }],
  customer: { id: 'walk-in', name: 'Walk-in' },
  totalDue: 112, change: 0, paymentMethod: 'CASH', payments: [{ method: 'CASH', amount: 112 }],
  siNumber: '000001', amountTendered: 112, transactionDate: when,
  total: 112, date: when.toISOString(),
};
const reading: any = {
  reportDate: when, paymentMethods: [{ name: 'CASH', amount: 100 }], cashierName: 'Ana',
  shiftStart: when, shiftEnd: null, startingCash: 0, cashInDrawer: 100, cashDenominations: [],
  netSales: 100, grossSales: 100, discountSummary: [], returns: 0, discounts: 0, voidAmount: 0,
  vatSales: 89.29, vatAmount: 10.71, vatExempt: 0, zeroRated: 0, nonVat: 0, previousReading: 0,
  runningTotal: 100, cashSales: 100, transactionCount: 1,
};
const overall = (s: any): any => ({
  terminalId: 'T1', terminalName: 'Counter 1', startDate: when.toISOString(), endDate: when.toISOString(),
  grossSales: 100, netSales: 100, totalDiscounts: 0, transactionCount: 1, vatSales: 89.29, vatAmount: 10.71,
  vatExempt: 0, zeroRated: 0, nonVat: 0, voidAmount: 0, voidCount: 0, returnAmount: 0, returnCount: 0,
  vatAdjustment: 0, startingCash: 0, cashSales: 100, cashInDrawer: 100, actualCash: 100, variance: 0,
  paymentMethods: [{ name: 'Cash', amount: 100 }], discountSummary: [],
  salesAdjustment: { void: { count: 0, amount: 0 }, return: { count: 0, amount: 0 } },
  terminals: [], cashiers: [], businessSettings: s, terminalInfo: { min: 'M', sn: 'S' },
});
const slip = (s: any): any => ({
  creditSlipId: 'MC-1', mcNumber: 'MC-1', originalSoNumber: '1', siNumber: '000001', customerName: 'Walk-in',
  date: when.toISOString(), expiryDate: when.toISOString(), cashierName: 'Ana', totalAmount: 50,
  items: [{ name: 'Soap', quantity: 1, price: 50, total: 50 }],
  returnedItem: { name: 'Soap', quantity: 1, price: 50, total: 50 },
  newItem: { name: 'Soap', quantity: 1, price: 50, total: 50 }, balance: 0, businessSettings: s,
});

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
const html = (el: React.ReactElement) =>
  renderToStaticMarkup(el).replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ');

const renderers: Array<[string, (s: any) => string]> = [
  ['thermal invoice', (s) => text(new ReceiptGenerator().generateReceipt(sale, s))],
  ['on-screen receipt', (s) => html(React.createElement(ReceiptView, { saleDetails: sale, settings: s }))],
  ['large invoice', (s) => html(React.createElement(LargeInvoiceView, { saleDetails: sale, settings: s }))],
  ['Z-reading print', (s) => text(new ZReadingGenerator().generate(reading, s))],
  ['Z-reading preview', (s) => html(React.createElement(ZReadingPreview as any, { data: reading, businessSettings: s, printerFormat: '58mm' }))],
  ['X-reading print', (s) => text(new XReadingGenerator().generate({ ...reading, ...s }))],
  ['X-reading preview', (s) => html(React.createElement(XReadingPreview as any, { data: reading, businessSettings: s, printerFormat: '58mm' }))],
  ['overall print', (s) => text(new OverallReadingGenerator().generate(overall(s)))],
  ['overall preview', (s) => html(React.createElement(OverallReadingPreview as any, { data: overall(s), printerFormat: '58mm' }))],
  ['overall A4', (s) => html(React.createElement(OverallReadingPreview as any, { data: overall(s), printerFormat: 'A4' }))],
  ['void slip', (s) => text(new VoidSlipGenerator().generateVoidSlip(sale, s))],
  ['credit slip print', (s) => text(new CreditSlipGenerator().generate(slip(s)))],
  ['credit slip view', (s) => html(React.createElement(CreditSlipView as any, { creditDetails: slip(s), settings: s }))],
  ['exchange slip', (s) => text(new ExchangeSlipGenerator().generate(slip(s)))],
];

const failures: string[] = [];
for (const [name, render] of renderers) {
  try {
    const filled = render(settingsWith).replace(/\s+/g, ' ');
    for (const value of ['Sample Soft Corp', '45 Osmena Blvd', '111-222-333-000', 'ACC-777', '01/15/2026']) {
      assert.ok(filled.includes(value), `missing "${value}"`);
    }
    assert.ok(!filled.includes('Bhagoh'), 'the supplier footer replaces the old fixed credit line');
    assert.ok(!render(business).includes('Accred. No.'), 'nothing prints while no supplier field is filled');
  } catch (e: any) {
    failures.push(`${name}: ${e.message}`);
  }
}
assert.deepEqual(failures, []);

console.log('✓ every printout carries the supplier accreditation footer');
