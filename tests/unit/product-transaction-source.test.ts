import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fetchProductTransactionDetail } from '../../lib/product-transaction-export';

// Exporting Sales by Product with Source = POS or Backoffice attached detail
// lines from BOTH, so the lines did not add up to the product row above them.
async function main() {
  const urls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ success: true, data: [] }));
  }) as typeof fetch;

  await fetchProductTransactionDetail({ source: 'pos' });
  await fetchProductTransactionDetail({ source: 'backoffice' });
  await fetchProductTransactionDetail({ source: 'all' });
  assert.match(urls[0], /[?&]source=pos\b/);
  assert.match(urls[1], /[?&]source=backoffice\b/);
  assert.ok(!urls[2].includes('source='), 'all sends no filter');

  const page = fs.readFileSync('app/(app)/reports/sales/by-product/page.tsx', 'utf8');
  assert.match(page, /fetchProductTransactionDetail\(\{[^}]*source: sourceFilter/,
    'the page must pass its Source filter to the export');

  console.log('✓ product-transaction-source');
}
main().catch((e) => { console.error(e); process.exit(1); });
