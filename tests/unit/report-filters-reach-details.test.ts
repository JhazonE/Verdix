import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bucketRange } from '../../lib/sales-date-bucket';
import { salesByHourOfDay } from '../../lib/sales-date-bucket';

// Exports and expanded rows used to ignore some of the filters the report above
// them was using, so their lines did not add up to it.
const read = (p: string) => fs.readFileSync(p, 'utf8');

// --- Sales by Date: which transactions belong to a row ---
assert.deepEqual(bucketRange('2026-12-04', 'daily'), { startDate: '2026-12-04', endDate: '2026-12-04' });
assert.deepEqual(bucketRange('2026-12-01', 'monthly'), { startDate: '2026-12-01', endDate: '2026-12-31' });
assert.deepEqual(bucketRange('2028-02-01', 'monthly'), { startDate: '2028-02-01', endDate: '2028-02-29' });
assert.deepEqual(
  bucketRange('2026-12-01', 'monthly', '2026-12-05', '2026-12-10'),
  { startDate: '2026-12-05', endDate: '2026-12-10' },
  'a month row only covers the part of it inside the chosen range');
assert.deepEqual(bucketRange('2026-12-04T14:00:00', 'hourly'),
  { startDate: '2026-12-04', endDate: '2026-12-04', hour: 14 });

const byDateUtils = read('app/(app)/sales/by-date/use-by-date-utils.ts');
assert.match(byDateUtils, /params\.append\('source', sourceFilter\)/, 'by-date export follows Source');
assert.match(byDateUtils, /matchesSearch/, 'by-date export follows Search');
const byDateDetail = read('app/(app)/sales/by-date/ByDateTransactions.tsx');
for (const p of ['terminalId', 'paymentMethod', 'source', 'hour'])
  assert.ok(byDateDetail.includes(`'${p}'`), `by-date detail sends ${p}`);
const tx = read('app/api/sales/transactions/route.ts');
assert.ok(tx.includes('HOUR(pt.transaction_time) = ?') && tx.includes('HOUR(sinv.created_at) = ?'),
  'both sources honour ?hour=');

// --- Sales by Product/Service ---
const byProduct = read('app/(app)/sales/by-product/ByProductTable.tsx');
assert.match(byProduct, /<ProductTransactionHistory[\s\S]*?cashier=[\s\S]*?reference=/);
assert.ok(read('app/api/sales/product-transactions/route.ts').includes('al.reference_no LIKE ?'));

// --- POS Sales Detail ---
assert.match(read('app/(app)/sales/details/use-details-utils.ts'), /params\.append\('search', searchTerm\)/);

// --- Sales Analysis hourly chart: whole range, summed per hour of day ---
const hours = salesByHourOfDay([
  { date: '2026-12-01T09:00:00', totalRevenue: 100, transactionCount: 1 },
  { date: '2026-12-02T09:00:00', totalRevenue: 50.5, transactionCount: 2 },
  { date: '2026-12-02T23:00:00', totalRevenue: 10, transactionCount: 1 },
]);
assert.equal(hours.length, 24);
assert.deepEqual(hours[9], { hour: '09:00', sales: 150.5, count: 3 });
assert.deepEqual(hours[23], { hour: '23:00', sales: 10, count: 1 });
assert.deepEqual(hours[0], { hour: '00:00', sales: 0, count: 0 });

// --- Product Velocity: search runs in the API, for screen, print and Excel ---
assert.ok(read('app/api/reports/velocity/route.ts').includes('p.name LIKE ? OR p.barcode LIKE ?'));
const velocity = read('app/(app)/reports/velocity/page.tsx');
assert.equal((velocity.match(/buildParams\(/g) || []).length, 3, 'all three requests share one set of filters');

console.log('✓ report-filters-reach-details');
