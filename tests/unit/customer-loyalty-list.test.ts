/**
 * The Customer Loyalty page fetches /api/customer-loyalty with no paging params
 * and searches and paginates the result in the browser. The route used to
 * default to LIMIT 10, so only the 10 newest cards were ever listed or
 * searchable. No `limit` now means every card; an explicit one still applies.
 *
 * Drives the real route handler. Everything carries the TEST-LOY-LIST- prefix
 * and is removed in `finally` (loyalty rows cascade from their customer).
 */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { query } from '../../lib/mysql';
import { GET } from '../../app/api/customer-loyalty/route';

const P = 'TEST-LOY-LIST-';
const COUNT = 12;

async function cleanup() {
  await query(`DELETE FROM customer_loyalty WHERE id LIKE ?`, [`${P}%`]);
  await query(`DELETE FROM customers WHERE id LIKE ?`, [`${P}%`]);
}

async function list(params: string) {
  const res = await GET(new NextRequest(`http://localhost/api/customer-loyalty${params}`));
  const body: any = await res.json();
  assert.equal(res.status, 200, `list ok: ${JSON.stringify(body)}`);
  return body;
}

(async () => {
  await cleanup();
  try {
    for (let i = 1; i <= COUNT; i++) {
      await query(`INSERT INTO customers (id, name) VALUES (?, ?)`, [`${P}C${i}`, `${P}Customer ${i}`]);
      await query(`INSERT INTO customer_loyalty (id, customer_id) VALUES (?, ?)`, [`${P}L${i}`, `${P}C${i}`]);
    }
    const mine = (body: any) => body.data.filter((r: any) => String(r.id).startsWith(P)).length;

    const all = await list('');
    assert.equal(mine(all), COUNT, 'no limit returns every card');
    assert.equal(all.data.length, Number(all.pagination.total));
    assert.equal(all.pagination.hasMore, false);

    const one = await list(`?customerId=${P}C3&limit=1`);
    assert.equal(one.data.length, 1, 'the POS single-card lookup still works');

    const page = await list(`?search=${P}&limit=5&offset=10`);
    assert.equal(page.data.length, 2, 'explicit limit and offset still apply');
    assert.equal(page.pagination.hasMore, false);
  } finally {
    await cleanup();
  }
  console.log('✓ customer-loyalty list: no limit returns every card');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
