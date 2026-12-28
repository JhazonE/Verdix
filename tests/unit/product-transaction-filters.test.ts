import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fetchProductTransactionDetail } from '../../lib/product-transaction-export';

// The Sales by Product row, its on-screen Transaction History and its export
// must cover the same lines. The history ignored Source, and both ignored Tax
// Type, so the lines did not add up to the row above them.
async function main() {
  const urls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ success: true, data: [] }));
  }) as typeof fetch;
  await fetchProductTransactionDetail({ taxType: 'VAT_EXEMPT', productId: 'p1' });
  await fetchProductTransactionDetail({ taxType: 'all' });
  assert.match(urls[0], /[?&]taxType=VAT_EXEMPT\b/);
  assert.match(urls[0], /[?&]productId=p1\b/);
  assert.ok(!urls[1].includes('taxType='), 'all sends no filter');

  const route = fs.readFileSync('app/api/sales/product-transactions/route.ts', 'utf8');
  assert.ok(route.includes("taxTypeFilterSql('pti')"), 'POS lines are filtered by tax bucket');
  assert.ok(/source === 'pos' \|\| taxType/.test(route),
    'invoices and orders record no tax type, so a tax filter drops them, as by-product does');

  const page = fs.readFileSync('app/(app)/reports/sales/by-product/page.tsx', 'utf8');
  assert.match(page, /fetchProductTransactionDetail\(\{[^}]*taxType: appliedTaxType/);
  const history = page.slice(page.indexOf('<ProductTransactionHistory'));
  assert.match(history.slice(0, 500), /source=\{sourceFilter\}/);
  assert.match(history.slice(0, 500), /taxType=\{appliedTaxType\}/);

  const component = fs.readFileSync('components/reports/ProductTransactionHistory.tsx', 'utf8');
  assert.ok(component.includes('fetchProductTransactionDetail('), 'history and export share one fetch');

  console.log('✓ product-transaction-filters');
}
main().catch((e) => { console.error(e); process.exit(1); });
