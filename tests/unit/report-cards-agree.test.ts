import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { expandBatchLine, batchLabel } from '../../lib/batch-analysis-rows';
import { readingTotals } from '../../lib/reading-totals';

// The summary cards on the sales reports (Revenue, Cost, Profit, Qty) showed
// different figures for the same period. Three causes, each asserted here:
//
//  1. Batch Profit counted VOIDED sales and ignored RETURNS (a return line has
//     no batch_source, and the query required one). On the live DB that put it
//     PHP 310.00 above every other report for 2026-11 (a 145 void + a 165
//     return).
//  2. Sales by Date summed its cards from the CURRENT PAGE of days only.
//  3. Sales Analysis fetched /api/sales/by-date without a limit, so its cards
//     covered only the 10 most recent days of the range.

const read = (rel: string) =>
  fs.readFileSync(path.join(__dirname, '../..', rel), 'utf-8').replace(/\r\n/g, '\n');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|--).*$/gm, '');

// --- 1. Batch Profit -------------------------------------------------------

// A return line: no batch splits, quantity -1, priced 165, costed 115.
const ret = expandBatchLine({
  qtySold: -1, sellingPrice: 165, sellingUnitFactor: null,
  batchSource: null, fallbackUnitCost: 115,
});
assert.equal(ret.length, 1, 'a return line must produce a row, not vanish');
assert.equal(ret[0].qtySold, -1);
assert.equal(ret[0].lineRevenue, -165, 'a return reduces revenue');
assert.equal(ret[0].lineCost, -115, 'a return reduces cost');
assert.equal(ret[0].batchType, 'return');
// ...and is labelled as a return, not left blank: the page only recognised
// the old 'fallback' id, so a null batchId rendered an empty Source Batch.
assert.equal(batchLabel(ret[0]), 'Return');
assert.equal(batchLabel({ batchId: null, batchType: 'unbatched' }), 'Untracked');
assert.equal(batchLabel({ batchId: 'fallback', batchType: 'batch' }), 'Untracked');
assert.equal(batchLabel({ batchId: '426069', batchType: 'batch' }), '426069');

// A case of 12 (factor 12) sold at 1200 with no batch record: base-unit qty
// and a per-base-unit price/cost, so revenue is still 1200, not 14,400.
const unbatched = expandBatchLine({
  qtySold: 1, sellingPrice: 1200, sellingUnitFactor: 12,
  batchSource: null, fallbackUnitCost: 960,
});
assert.equal(unbatched[0].qtySold, 12);
assert.equal(unbatched[0].lineRevenue, 1200);
assert.equal(unbatched[0].lineCost, 960);

// A batched sale keeps its per-batch split exactly as before.
const batched = expandBatchLine({
  qtySold: 2, sellingPrice: 145, sellingUnitFactor: 1,
  batchSource: JSON.stringify([{ batchId: 'b1', qty: 1, unitCost: 90 }, { batchId: 'b2', qty: 1, unitCost: 95 }]),
  fallbackUnitCost: 999,
});
assert.equal(batched.length, 2);
assert.equal(batched[0].lineRevenue + batched[1].lineRevenue, 290);
assert.equal(batched[0].lineCost + batched[1].lineCost, 185, 'batch cost wins over the fallback');

const batch = stripComments(read('app/api/sales/batch-analysis/route.ts'));
assert.ok(batch.includes('posSaleSql('), 'batch analysis must exclude voided/training sales');
assert.ok(batch.includes('lineDateExpr('), 'a return must be dated by when it was returned');
assert.ok(!/batch_source IS NOT NULL/.test(batch), 'lines without batch_source (returns, legacy) must not be dropped');

// --- 2. Sales by Date cards ------------------------------------------------

const byDate = stripComments(read('app/api/sales/by-date/route.ts'));
assert.ok(/data: formattedData,\s*totals\b/.test(byDate), 'by-date must return range-wide totals');
const byDateUtils = stripComments(read('app/(app)/sales/by-date/use-by-date-utils.ts'));
assert.ok(
  !/summaryTotals\s*=\s*useMemo\([\s\S]{0,80}salesData\.reduce/.test(byDateUtils),
  'Sales by Date cards must not be summed from the current page'
);

// --- 3. Sales Analysis cards -----------------------------------------------

const analysis = stripComments(read('app/(app)/sales/analysis/use-analysis-queries.ts'));
assert.ok(/by-date[\s\S]*limit|limit[\s\S]*by-date/.test(analysis), 'analysis must request every bucket, not the default 10');

// --- 4. Product reports fetch the whole range --------------------------------

// Top by Sales / Top by Volume / Profit Margin were merged into Sales by
// Product. Each used to be its own page and none of them sorted, so Top by
// Volume came back in revenue order.
{
  const rel = 'app/(app)/reports/sales/by-product/page.tsx';
  const src = read(rel);
  assert.ok(!/'limit',\s*'1000'\)/.test(src), `${rel} must not cap at 1000 products`);
  assert.ok(/sortProductSales\(records, sortBy\)/.test(src), 'Sales by Product must rank the rows it shows');
  for (const s of ['revenue', 'volume', 'profit', 'margin']) {
    assert.ok(src.includes(`value: '${s}'`), `Rank by must offer ${s}`);
  }
  for (const [route, sort] of [['top-sales', 'revenue'], ['top-volume', 'volume'], ['profit-margin', 'margin']]) {
    assert.ok(
      read(`app/(app)/reports/sales/${route}/page.tsx`).includes(`/reports/sales/by-product?sort=${sort}`),
      `${route} must redirect to Sales by Product ranked by ${sort}`
    );
  }
}

// --- 5. Dashboard charts use the same definition of a sale -----------------
// They read sales_invoices whole, where the POS mirror of a sale is never
// voided or reduced by a return: Nov showed 8,415 by category vs 8,105.
for (const rel of ['app/api/sales/hourly/route.ts', 'app/api/sales/top-products/route.ts', 'app/api/sales/monthly-category/route.ts']) {
  const src = stripComments(read(rel));
  assert.ok(src.includes('posSaleSql('), `${rel} must scope POS sales with posSaleSql`);
  assert.ok(src.includes('backofficeInvoiceSql('), `${rel} must take only back-office rows from sales_invoices`);
  assert.ok(!/status\s*!=\s*'Voided'/.test(src), `${rel} must not use the old sales_invoices status filter`);
}

// --- 6. A return carries its original line's tax type ----------------------
// Without tax_type the column default 'VAT' applied, so returning a NON_VAT
// item booked negative VAT the sale never charged.
for (const rel of ['app/api/sales/returns/route.ts', 'app/api/sales/exchanges/route.ts']) {
  const src = stripComments(read(rel));
  for (const m of src.matchAll(/INSERT INTO pos_transaction_items \(([\s\S]*?)\)\s*VALUES/g)) {
    assert.ok(/tax_type/.test(m[1]), `${rel}: every pos_transaction_items insert must write tax_type`);
  }
}
assert.ok(/tax_type/.test(read('lib/pos/process-return-leg.ts')), 'return leg must read the original line tax_type');

// --- 7. Client-side counts skip return rows ---------------------------------
assert.ok(/transactionType !== 'return'/.test(read('app/(app)/reports/sales/summary/page.tsx')), 'Summary must not count a return as a transaction');

// Split Payments was its own report, over an endpoint that also listed voided
// sales. It is now Sales Summary's "Split Payments Only" filter, on the same
// /api/sales/transactions that excludes voids.
{
  const tx = stripComments(read('app/api/sales/transactions/route.ts'));
  assert.ok(/splitOnly/.test(tx) && /HAVING COUNT\(\*\) > 1/.test(tx), 'transactions API must support splitOnly');
  assert.ok(/payments:\s*paymentsByTransaction/.test(tx), 'transactions API must return every tender row');
  const summary = read('app/(app)/reports/sales/summary/page.tsx');
  assert.ok(summary.includes("params.append('splitOnly', 'true')"), 'Sales Summary must offer the split-only filter');
  assert.ok(read('app/(app)/reports/sales/split-payments/page.tsx').includes('/reports/sales/summary?payment=split'),
    'Split Payments must redirect to Sales Summary filtered to split payments');
}
assert.ok(/transactionType !== 'return'/.test(read('app/(app)/reports/sales/by-customer/page.tsx')), 'By Customer must not count a return as a purchase');

// --- 8. Readings: a return is deducted from net, not added to gross ---------
// Nov 3 00:55 → now on the live DB: no sales, a 145 void, a 165 return.
// Old: gross 310, net 0. Right: gross 145 (the voided sale was rung up),
// net −165 (matches Sales by Date for Nov 4).
{
  const { gross, net } = readingTotals({ sales: 0, discounts: 0, voids: 145, returns: 165 });
  assert.equal(gross, 145);
  assert.equal(net, -165);
  // Nov 1–13 on COUNTER 1: sales 7,785, one 165 return, one 145 void.
  const nov = readingTotals({ sales: 7785, discounts: 0, voids: 145, returns: 165 });
  assert.equal(nov.net, 7620, 'net must match BIR Summary / Sales by Tax Type (7,620)');
  assert.equal(nov.gross, 7930);
}
for (const rel of ['app/api/sales/z-reading/route.ts', 'app/api/sales/overall-reading/route.ts', 'app/api/sales/x-reading/route.ts']) {
  assert.ok(read(rel).includes('readingTotals('), `${rel} must use lib/reading-totals.ts`);
}
{
  const z = stripComments(read('app/api/sales/z-reading/route.ts'));
  // Filing path used the old returns query: SUM(st.total) WHERE status='Returned'.
  assert.ok(!/SUM\(\s*st\.total\s*\)\s*as\s+total_returns/i.test(z), 'Z commit must not take returns from st.total');
  assert.ok(!/st\.status\s*=\s*'Returned'/.test(z), "Z must not find returns by status = 'Returned'");
  // A sale with a return has two pos_transactions rows; joining both doubled it.
  for (const m of z.matchAll(/JOIN pos_transactions pt ON st\.id = pt\.sale_id([^\n]*)/g)) {
    assert.ok(/transaction_type = 'sale'/.test(m[1]), 'Z sale joins must be restricted to the sale row');
  }
}

// --- 9. Report audit (2026-11) ----------------------------------------------
{
  // Statutory discounts: a voided or training sale granted no discount.
  const disc = stripComments(read('app/api/sales/discounts/route.ts'));
  assert.ok(/NOT IN \('Void', 'Voided'\)/.test(disc), 'discounts must exclude voided sales');
  assert.ok(/is_training/.test(disc), 'discounts must exclude training sales');

  // Purchases: a cancelled PO is not spend; batches are collapsed per (PO, product).
  for (const rel of ['app/api/reports/purchases/by-supplier/route.ts', 'app/api/reports/purchases/by-product/route.ts']) {
    assert.ok(/<> 'Cancelled'/.test(stripComments(read(rel))), `${rel} must exclude cancelled POs`);
  }
  const pbp = stripComments(read('app/api/reports/purchases/by-product/route.ts'));
  assert.ok(/GROUP BY purchase_order_id, product_id\s*\) ib/.test(pbp),
    'purchases by product must join one batch row per (PO, product), not every batch');

  // Velocity: the shared sale predicate, sold products only on fast/slow, no services.
  const vel = stripComments(read('app/api/reports/velocity/route.ts'));
  assert.ok(vel.includes('posSaleSql('), 'velocity must use posSaleSql (training sales are not movement)');
  assert.ok(/JOIN \( \$\{soldLines\} \) AS sold/.test(vel), 'velocity fast/slow must list only products that sold');
  // Back-office invoices are sales too; without them an item sold only by
  // invoice showed as "not moving".
  assert.ok(vel.includes('backofficeInvoiceSql('), 'velocity must count back-office invoice sales');
  assert.ok(vel.includes('lineDateExpr('), 'velocity must date a return by when it was returned');
  assert.ok((vel.match(/p\.type = 'standard'/g) || []).length >= 2, 'velocity must leave services out of every tab');

  // Every PDF export covers the searched rows, like its Excel export.
  for (const rel of [
    'app/(app)/reports/purchases/by-product/page.tsx',
    'app/(app)/reports/purchases/by-supplier/page.tsx',
    'app/(app)/reports/purchases/summary/page.tsx',
    'app/(app)/reports/sales/by-customer/page.tsx',
    'app/(app)/reports/sales/returns/page.tsx',
    'app/(app)/reports/sales/summary/page.tsx',
    'app/(app)/reports/sales/by-product/page.tsx',
  ]) {
    const src = read(rel);
    const pdf = src.slice(src.indexOf('const exportToPDF'), src.indexOf('const exportToExcel'));
    assert.ok(pdf.includes('rows: filteredRecords'), `${rel}: PDF must export the searched rows`);
    assert.ok(pdf.includes('summarize(filteredRecords)'), `${rel}: PDF totals must cover the searched rows`);
  }
  const fy = read('app/(app)/reports/fiscal-year/page.tsx');
  const fyPdf = fy.slice(fy.indexOf('const exportToPDF'), fy.indexOf('const exportToExcel'));
  assert.ok(fyPdf.includes('rows: filteredMonths') && !fyPdf.includes('report.summary'),
    'Fiscal Year PDF must export the searched months with their own totals');
}

// --- 10. BIR Sales Summary reconciles with the Z-reading ---------------------
{
  const bir = stripComments(read('app/api/sales/bir-summary/route.ts'));
  // Returns were looked up by a status nothing sets, so the column read 0.
  assert.ok(!/st\.status = 'Returned'/.test(bir), "BIR summary must not find returns by status = 'Returned'");
  assert.ok(/pt\.transaction_type = 'return'/.test(bir), 'BIR summary must take returns from the return rows');
  // Sales columns read sale lines only; the return is a deduction, not a negative sale.
  assert.ok(/\$\{validSale\} AND pt\.transaction_type = 'sale'/.test(bir), 'BIR daily sales columns must read sale lines only');
  assert.ok(/grossSales: num\(r\.gross_sales\) \+ voids/.test(bir), 'BIR gross must include voids (gross = sales + discounts + voids)');
  assert.ok(/netSales = num\(r\.net_sales\) - returns/.test(bir), 'BIR net must be sales less returns');
  // Statutory books carry the BIR SI/OR number, not the receipt counter.
  assert.ok(!/receipt_number/.test(bir.slice(bir.indexOf('buildBook'))), 'BIR sales books must not use receipt_number as the SI/OR number');
  assert.ok(/MAX\(st\.si_number\)/.test(bir), 'BIR sales books must use si_number');
  const disc = stripComments(read('app/api/sales/discounts/route.ts'));
  assert.ok(/si_number/.test(disc), 'statutory discount report must carry the SI number');
}

// Sales Transactions excludes training sales, as Sales by Date, Fiscal Year and
// the readings do; it used to count them in its list and cards.
{
  const tx = stripComments(read('app/api/sales/transactions/route.ts'));
  assert.ok(/whereClause \+= ' AND COALESCE\(pt\.is_training, 0\) = 0'/.test(tx),
    'Sales Transactions must exclude training sales');
}

// Sales by Product (and its drill-down and filter options) read POS sales with
// `st.status = 'Paid'`, which drops Charge sales part-settled by account
// credit ('Partially Paid') and Pending charges, while Sales Transactions
// counts them: 2026 showed 31,501 vs 31,661 (60 of it part-paid charges).
// It also subtracted the line discount from profit a second time, although
// sale_items.price / line_total are already net of it.
for (const rel of [
  'app/api/sales/by-product/route.ts',
  'app/api/sales/product-transactions/route.ts',
  'app/api/sales/by-product/attributes/route.ts',
]) {
  const src = stripComments(read(rel));
  assert.ok(src.includes('posSaleSql('), `${rel} must scope POS sales with posSaleSql`);
  assert.ok(!/st\.status\s*=\s*'Paid'/.test(src), `${rel} must not keep only status = 'Paid' POS sales`);
}
{
  const bp = stripComments(read('app/api/sales/by-product/route.ts'));
  assert.ok(!/profitOf\([^)]*-\s*(aggDiscount|parseFloat\(row\.total_discount)/.test(bp),
    'by-product must not deduct the discount from profit again (revenue is already net)');
  const pt = stripComments(read('app/api/sales/product-transactions/route.ts'));
  assert.ok(!/price \* quantity - discount/.test(pt),
    'product-transactions must not deduct the discount from an already-discounted price');
}

// Sales Transactions counts a back-office invoice's TOTAL, shipping included;
// the product-level reports sum item lines. So shipping is BILLED as a
// "Shipping Fee" service line (lib/shipping-line.ts), never left in the header
// column, by both ways an invoice is written. The service line takes no stock
// and a void gives none back.
{
  const create = stripComments(read('src/core/sales/application/CreateSaleUseCase.ts'));
  assert.ok(/SHIPPING_PRODUCT_ID/.test(create) && /shipping: 0/.test(create),
    'Add Invoice must bill shipping as a Shipping Fee line');
  assert.ok(/type = 'service'/.test(create), 'Add Invoice must not deduct stock for service lines');
  const fromOrder = stripComments(read('app/api/sales/invoices/route.ts'));
  assert.ok(/SHIPPING_PRODUCT_ID/.test(fromOrder), 'order → invoice must bill shipping as a Shipping Fee line');
  const voidRoute = stripComments(read('app/api/sales/invoices/[id]/void/route.ts'));
  assert.ok(/serviceProductIds\.has/.test(voidRoute), 'invoice void must not restock service lines');
}

console.log('✓ report-cards-agree');
