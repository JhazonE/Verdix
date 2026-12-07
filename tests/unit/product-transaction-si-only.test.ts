import assert from 'node:assert/strict';
import { DETAIL_HEADERS, detailCells, type ProductTransactionLine } from '../../lib/product-transaction-export';

// Sales by Product's detail shows the SI number only — never the per-terminal
// order number labelled "OR #" beside it. The order number stands in only
// when a line has no SI (training sales, rows predating si_number).

const base: ProductTransactionLine = {
  productId: 'p1', productName: 'Foil', date: '2026-12-07T10:51:00',
  orderNumber: '9128', siNumber: '25', customerName: 'Walk-in Customer',
  quantity: 1, price: 2970, unitCost: 1997.74, discount: 0,
  total: 2970, lineCost: 1997.74, profit: 972.26,
};

assert.equal(DETAIL_HEADERS[1], 'SI No.', 'column is headed SI No.');
assert.ok(!DETAIL_HEADERS.some((h) => /\bOR\b/.test(h)), 'no header mentions OR');

assert.equal(detailCells(base)[1], '000025', 'SI number alone, zero-padded');
assert.ok(!detailCells(base)[1].includes('9128'), 'order number is not shown beside the SI');
assert.equal(detailCells({ ...base, siNumber: null })[1], '9128', 'order number only when there is no SI');
assert.equal(detailCells({ ...base, siNumber: 'INV-000007' })[1], 'INV-000007', 'a non-numeric reference is left as-is');

console.log('✓ product-transaction-si-only');
