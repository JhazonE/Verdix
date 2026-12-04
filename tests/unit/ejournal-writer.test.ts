import assert from 'node:assert/strict';
import { buildFiles } from '../../lib/ejournal/ejournal-build';
import type { EJournalData } from '../../lib/ejournal/types';

const when = new Date('2026-07-21T10:00:00');
const data: EJournalData = {
  settings: { businessName: 'S', paperSize: '80mm', supplierName: 'Sample Soft Corp' },
  salesInvoices: [{
    voided: true,
    details: {
      items: [{ name: 'A', quantity: 1, price: 10, discount: 0 }],
      customer: null, totalDue: 10, change: 0, paymentMethod: 'CASH', siNumber: '000001',
      transactionDate: when, terminalMin: 'MIN-T1',
    },
  }],
  voided: [],
  merchandiseCredits: [],
  xReadings: [{
    partial: true,
    data: { reportDate: when, paymentMethods: [], cashierName: 'Ana', startingCash: 0, cashInDrawer: 0 },
  }],
  zReadings: [],
};

const files = buildFiles(data);
assert.ok(files['sales-invoices'].includes('SI NO.: 000001'), 'sales file has the SI');
assert.ok(files['sales-invoices'].includes('MIN: MIN-T1'), "the invoice carries its terminal's MIN");
assert.ok(files['sales-invoices'].includes('LATER VOIDED'), 'a voided invoice is marked above its copy');
assert.ok(files['sales-invoices'].includes('Sample Soft Corp'), 'supplier footer');
// 80mm paper copies at 48 columns.
assert.ok(files['sales-invoices'].includes('-'.repeat(48)), '80mm width');
assert.ok(files['x-readings'].includes('X-READING REPORT'));
assert.ok(files['x-readings'].includes('Sample Soft Corp'), 'supplier footer on the X-reading');
assert.ok(files['x-readings'].includes('not stored for this reading'), 'a pre-snapshot reading says so');
assert.ok(files['voided'].includes('No voided'), 'empty voided file has explicit note');
assert.ok(files['merchandise-credits'].includes('No merchandise credits'), 'empty credits note');
assert.ok(files['z-reading'].includes('No Z-reading'), 'empty z note');

console.log('✓ e-journal files are copies of the printed documents');
