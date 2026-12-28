import assert from 'node:assert/strict';
import fs from 'node:fs';

// The exported Sales by Product detail printed every sale at 00:00: it showed
// invoice_date, a DATE column. The displayed date must carry the time of sale,
// while the range filter stays on transaction_date like /api/sales/by-product.
const src = fs.readFileSync('app/api/sales/product-transactions/route.ts', 'utf8');

assert.ok(src.includes('date: r.occurred_at'), 'the line date must be the time of sale');
assert.equal((src.match(/ as occurred_at,/g) || []).length, 4, 'all three sources (and the outer select) supply it');
assert.ok(src.includes('pt.transaction_time'), 'POS lines use the till time, as on screen');
assert.ok(src.includes('DATE(al.transaction_date) >= ?'), 'the range filter must not move');

console.log('✓ product-transaction-time');
