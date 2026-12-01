import assert from 'node:assert/strict';
import { applyMatchedItems, APPLY_CHUNK_SIZE, type PriceUpdateItem } from '../../lib/price-list-import';

// A chunk is one transaction. If a later row in it throws, the whole chunk
// rolls back, so rows counted as applied/skipped earlier in that same chunk
// never reached the database and must not appear in the totals.

const item = (id: string): PriceUpdateItem => ({
  productId: id, baseUnitBarcode: id, barcode: id, productName: id, field: 'price',
  oldValue: 1, newValue: 2, adjustmentType: 'exact', adjustmentValue: 2,
});

// Fake transaction: runs the callback against a scripted connection. Throwing
// from the callback stands in for a rollback.
const fakeTransaction = async (fn: (c: any) => Promise<void>) => {
  const connection = {
    async query(sql: string, params: any[]) {
      if (sql.startsWith('SELECT id, cost, type FROM products')) {
        return [params[0] === 'missing' ? [] : [{ id: params[0], cost: 1 }]];
      }
      if (sql.includes('FROM product_selling_units')) return [[{ id: `u-${params[0]}`, cost: 1, is_base: 1 }]];
      if (sql.startsWith('UPDATE products SET price') && params[1] === 'boom') throw new Error('deadlock');
      return [{}];
    },
  };
  await fn(connection);
};

(async () => {
  const good = Array.from({ length: APPLY_CHUNK_SIZE }, (_, i) => item(`ok-${i}`));
  // Second chunk: one row skipped, one applied, then a throw -> whole chunk rolls back.
  const items = [...good, item('missing'), item('fine'), item('boom')];

  const out = await applyMatchedItems(items, undefined, fakeTransaction as any);

  assert.equal(out.error, 'deadlock', 'the failure is reported');
  assert.equal(out.applied, APPLY_CHUNK_SIZE, 'only the committed chunk counts as applied');
  assert.equal(out.skipped.length, 0, 'a skip recorded inside a rolled-back chunk is not reported');

  // ─── packages: price may be written, cost never (products or unit row) ──
  {
    const writes: { sql: string; params: any[] }[] = [];
    const types: Record<string, string> = { PKG: 'package', STD: 'standard' };
    const txn = async (fn: (c: any) => Promise<void>) => {
      await fn({
        async query(sql: string, params: any[]) {
          if (sql.startsWith('SELECT id, cost, type FROM products')) {
            return [[{ id: params[0], cost: params[0] === 'PKG' ? null : 3, type: types[params[0]] }]];
          }
          if (sql.includes('FROM product_selling_units')) return [[{ id: `u-${params[0]}`, cost: null, is_base: 1 }]];
          if (sql.startsWith('UPDATE')) writes.push({ sql, params });
          return [{}];
        },
      });
    };
    const mk = (id: string, field: 'price' | 'cost', adjustmentType: any = 'exact'): PriceUpdateItem => ({
      productId: id, baseUnitBarcode: id, barcode: id, productName: id, field,
      oldValue: 1, newValue: 9, adjustmentType, adjustmentValue: 9,
    });
    const res = await applyMatchedItems(
      [mk('PKG', 'price'), mk('PKG', 'cost'), mk('PKG', 'price', 'markup'), mk('STD', 'price'), mk('STD', 'cost')],
      undefined,
      txn as any,
    );
    const costWritesFor = (id: string) =>
      writes.filter((w) => /SET cost/.test(w.sql) && (w.params.includes(id) || w.params.includes(`u-${id}`)));
    const priceWritesFor = (id: string) =>
      writes.filter((w) => /^UPDATE (products|product_selling_units) SET price/.test(w.sql) && (w.params.includes(id) || w.params.includes(`u-${id}`)));
    assert.equal(costWritesFor('PKG').length, 0, 'no cost write of any kind for a package');
    assert.equal(priceWritesFor('PKG').length, 2, 'a package price writes products.price and its base unit');
    assert.ok(writes.every((w) => !(w.params.includes('PKG') && w.params[0] === 0)), 'no markup-from-NULL-cost price for a package');
    assert.equal(costWritesFor('STD').length, 2, 'a standard product still gets its cost written');
    assert.equal(priceWritesFor('STD').length, 2, 'and its price');
    assert.equal(res.applied, 3);
    assert.deepEqual(res.skipped.map((s) => s.productId), ['PKG', 'PKG']);
  }

  console.log('price-list-import-apply.test.ts passed');
})().catch((e) => { console.error(e); process.exit(1); });
