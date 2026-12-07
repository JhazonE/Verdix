import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptView } from '../../app/(app)/pos/receipt/ReceiptView';
import { ZReadingPreview } from '../../app/(app)/sales/z-reading/z-reading-preview';
import type { ZReadingData } from '../../lib/types';

// The browser (react-to-print) rendering path must show the same REPRINT
// watermark as the ESC/POS path (Tasks 1-2), since `printMode` defaults to
// 'browser' when unset in settings and every reprint must satisfy BIR Annex
// F checklist items #12 and #15 regardless of which print path is active.

const baseSaleDetails = {
  items: [{ name: 'Rice', price: 100, quantity: 1, discount: 0, taxType: 'VAT' } as any],
  customer: null,
  totalDue: 100,
  change: 0,
  paymentMethod: 'CASH',
};

// ─── ReceiptView (sale receipt) ──────────────────────────────────────────
const originalHtml = renderToStaticMarkup(
  React.createElement(ReceiptView, { saleDetails: baseSaleDetails, settings: null }),
);
assert.ok(!originalHtml.includes('REPRINT'), 'original browser-printed receipt has no REPRINT watermark');

const reprintHtml = renderToStaticMarkup(
  React.createElement(ReceiptView, {
    saleDetails: { ...baseSaleDetails, isReprint: true },
    settings: null,
  }),
);
assert.ok(reprintHtml.includes('REPRINT'), 'reprinted browser receipt shows REPRINT watermark');
assert.ok(reprintHtml.includes('Reprinted:'), 'reprinted browser receipt shows a reprint timestamp label');

console.log('✓ reprint-watermark-browser (ReceiptView)');

// ─── ReceiptView document type (SALES INVOICE vs OFFICIAL RECEIPT) ──────
const goodsHtml = renderToStaticMarkup(
  React.createElement(ReceiptView, { saleDetails: { ...baseSaleDetails, siNumber: '000123' }, settings: null }),
);
assert.ok(goodsHtml.includes('SALES INVOICE'), 'goods sale renders SALES INVOICE title');
assert.ok(goodsHtml.includes('SI NO.: 000123'), 'goods sale renders SI NO. line');

const servicesHtml = renderToStaticMarkup(
  React.createElement(ReceiptView, { saleDetails: { ...baseSaleDetails, birOrNumber: 'OR-000045' }, settings: null }),
);
assert.ok(servicesHtml.includes('OFFICIAL RECEIPT'), 'services sale renders OFFICIAL RECEIPT title');
assert.ok(servicesHtml.includes('OR NO.: OR-000045'), 'services sale renders OR NO. line');

console.log('✓ reprint-watermark-browser (document type)');

// ─── ZReadingPreview (Z-reading) ─────────────────────────────────────────
const baseZData: ZReadingData = {
  id: 'PREVIEW',
  date: '2026-08-10',
  reportDate: new Date('2026-08-10T18:00:00'),
  grossSales: 1000,
  returns: 0,
  discounts: 0,
  netSales: 1000,
  vatSales: 892.86,
  vatAmount: 107.14,
  vatExempt: 0,
  zeroRated: 0,
  nonVat: 0,
  paymentMethods: [{ name: 'CASH', amount: 1000 }],
  transactionCount: 1,
  startingCash: 0,
  cashSales: 1000,
  cashInDrawer: 1000,
};

const freshZHtml = renderToStaticMarkup(
  React.createElement(ZReadingPreview, { data: baseZData, printerFormat: '58mm', businessSettings: null }),
);
assert.ok(!freshZHtml.includes('REPRINT'), 'fresh Z-reading preview (id=PREVIEW) has no REPRINT watermark');

const reprintZHtml = renderToStaticMarkup(
  React.createElement(ZReadingPreview, {
    data: { ...baseZData, id: 'z-2026-08-09-001' },
    printerFormat: '58mm',
    businessSettings: null,
  }),
);
assert.ok(reprintZHtml.includes('REPRINT'), 'historical Z-reading preview (id!=PREVIEW) shows REPRINT watermark');
assert.ok(reprintZHtml.includes('Reprinted:'), 'historical Z-reading preview shows a reprint timestamp label');

console.log('✓ reprint-watermark-browser (ZReadingPreview)');

// ─── ZReadingPreview OR-range fields ─────────────────────────────────────
const zWithOrRangesHtml = renderToStaticMarkup(
  React.createElement(ZReadingPreview, {
    data: {
      ...baseZData,
      minSaleOrId: 'OR-000100',
      maxSaleOrId: 'OR-000150',
      minVoidOrId: 'OR-000200',
      maxVoidOrId: 'OR-000210',
      minReturnOrId: 'OR-000300',
      maxReturnOrId: 'OR-000305',
    },
    printerFormat: '58mm',
    businessSettings: null,
  }),
);
assert.ok(zWithOrRangesHtml.includes('Beg. OR #:'), 'Z-reading preview renders "Beg. OR #:" label');
assert.ok(zWithOrRangesHtml.includes('OR-000100'), 'Z-reading preview renders beginning sale OR number');
assert.ok(zWithOrRangesHtml.includes('End. OR #:'), 'Z-reading preview renders "End. OR #:" label');
assert.ok(zWithOrRangesHtml.includes('OR-000150'), 'Z-reading preview renders ending sale OR number');
assert.ok(zWithOrRangesHtml.includes('Beg. VOID OR #:'), 'Z-reading preview renders "Beg. VOID OR #:" label');
assert.ok(zWithOrRangesHtml.includes('OR-000200'), 'Z-reading preview renders beginning void OR number');
assert.ok(zWithOrRangesHtml.includes('End. VOID OR #:'), 'Z-reading preview renders "End. VOID OR #:" label');
assert.ok(zWithOrRangesHtml.includes('OR-000210'), 'Z-reading preview renders ending void OR number');
assert.ok(zWithOrRangesHtml.includes('Beg. RETURN OR #:'), 'Z-reading preview renders "Beg. RETURN OR #:" label');
assert.ok(zWithOrRangesHtml.includes('OR-000300'), 'Z-reading preview renders beginning return OR number');
assert.ok(zWithOrRangesHtml.includes('End. RETURN OR #:'), 'Z-reading preview renders "End. RETURN OR #:" label');
assert.ok(zWithOrRangesHtml.includes('OR-000305'), 'Z-reading preview renders ending return OR number');

console.log('✓ reprint-watermark-browser (ZReadingPreview OR-range)');

// ─── ZReadingPreview OR-range defaults ───────────────────────────────────
const zWithoutOrRangesHtml = renderToStaticMarkup(
  React.createElement(ZReadingPreview, {
    data: baseZData, // no OR fields provided
    printerFormat: '58mm',
    businessSettings: null,
  }),
);
// When OR fields are missing (OR issuance stopped), no OR lines render
const defaultOrCount = (zWithoutOrRangesHtml.match(/OR-000000/g) || []).length;
assert.equal(defaultOrCount, 0, `Z-reading preview renders no OR-000000 placeholder (got ${defaultOrCount})`);
assert.ok(!zWithoutOrRangesHtml.includes('OR #:'), 'Z-reading preview renders no OR lines');

console.log('✓ reprint-watermark-browser (ZReadingPreview OR-range defaults)');
