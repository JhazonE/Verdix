import { test, expect } from '@playwright/test';
import { testQuery } from './helpers/db';
import { SO_CUSTOMER } from './fixtures/test-data';

/**
 * Standard nga produkto gikan sa Sales Order: sa delivery kuhaan ang FIFO
 * batches ug ma-record ang cost; sa invoice kopyahon kini.
 *
 * Kaniadto ang products.stock ra ang gikuhaan sa delivery, mao nga ang batches
 * nagpabilin (sobra ang inventory value) ug NULL ang cost sa invoice.
 */
const P = { id: 'E2E-SOCOST', name: 'E2E Order Cost Item' };
const CASE_ID = 'E2E-SOCOST-CASE';

async function order(request: any, item: Record<string, any>) {
  const body = await (await request.post('/api/sales/orders', {
    data: {
      customer: { id: SO_CUSTOMER.id, name: SO_CUSTOMER.name },
      orderDate: '2026-12-28', deliveryDate: '2026-12-28', paymentMethod: 'CASH', status: 'Pending',
      items: [{ product: P, price: 100, vatable: false, ...item }],
    },
  })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  return body.data.id as string;
}
const deliver = async (request: any, id: string) =>
  (await request.post(`/api/sales/orders/${id}/deliver`, { data: {} })).json();
const invoice = async (request: any, orderId: string) => {
  const body = await (await request.post('/api/sales/invoices', { data: { orderId } })).json();
  expect(body.success, JSON.stringify(body)).toBe(true);
  const rows: any = await testQuery(
    'SELECT cost_at_sale, batch_source FROM sales_invoice_items WHERE sales_invoice_id = ?', [body.data.id]);
  return rows[0];
};
const levels = async () => {
  const s: any = await testQuery('SELECT stock FROM products WHERE id = ?', [P.id]);
  const b: any = await testQuery(
    'SELECT COALESCE(SUM(quantity_remaining), 0) AS q FROM inventory_batches WHERE product_id = ?', [P.id]);
  return { stock: Number(s[0].stock), batches: Number(b[0].q) };
};

test.describe('Cost sa standard nga produkto gikan sa Sales Order', () => {
  test.beforeEach(async () => {
    test.setTimeout(120_000);
    await testQuery('DELETE FROM inventory_batches WHERE product_id = ?', [P.id]);
    await testQuery(
      `INSERT INTO products (id, name, description, sku, stock, price, cost, unit_of_measure, type)
       VALUES (?, ?, 'E2E', ?, 40, 100, 99, 'Piece', 'standard')
       ON DUPLICATE KEY UPDATE stock = 40, cost = 99`, [P.id, P.name, P.id]);
    await testQuery(
      `INSERT IGNORE INTO product_selling_units (id, product_id, name, factor, price, is_base)
       VALUES ('E2E-SOCOST-PC', ?, 'Piece', 1, 100, 1), (?, ?, 'Case', 12, 1100, 0)`, [P.id, CASE_ID, P.id]);
    // Daan nga batch: 2 @ 50. Bag-o: 38 @ 60.
    for (const [id, date, qty, cost] of [['E2E-SOB1', '2026-01-01', 2, 50], ['E2E-SOB2', '2026-02-01', 38, 60]]) {
      await testQuery(
        `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type)
         VALUES (?, ?, ?, ?, ?, ?, 100, 'purchase')`, [id, P.id, date, qty, qty, cost]);
    }
  });

  test('FIFO cost ma-record sa delivery ug makopya sa invoice', async ({ request }) => {
    const id = await order(request, { quantity: 4 });
    expect((await deliver(request, id)).success).toBe(true);
    expect(await levels()).toEqual({ stock: 36, batches: 36 });

    // Ang pag-usab sa cost human sa delivery dili mo-apekto.
    await testQuery('UPDATE products SET cost = 500 WHERE id = ?', [P.id]);
    const line = await invoice(request, id);
    expect(Number(line.cost_at_sale)).toBe(55); // (2×50 + 2×60) / 4
    const splits = typeof line.batch_source === 'string' ? JSON.parse(line.batch_source) : line.batch_source;
    expect(splits.map((s: any) => [s.batchId, Number(s.qty)])).toEqual([['E2E-SOB1', 2], ['E2E-SOB2', 2]]);
    // Ang pag-invoice dili mokuha pag-usab.
    expect(await levels()).toEqual({ stock: 36, batches: 36 });
  });

  test('Case: ang cost kay per selling unit', async ({ request }) => {
    const id = await order(request, {
      quantity: 1, price: 1100, sellingUnitId: CASE_ID, sellingUnitName: 'Case', sellingUnitFactor: 12,
    });
    expect((await deliver(request, id)).success).toBe(true);
    expect(await levels()).toEqual({ stock: 28, batches: 28 });
    expect(Number((await invoice(request, id)).cost_at_sale)).toBeCloseTo(700, 1); // 2×50 + 10×60
  });

  test('Delete sa delivered nga order: parehas gihapon ang stock ug batches', async ({ request }) => {
    const id = await order(request, { quantity: 4 });
    expect((await deliver(request, id)).success).toBe(true);
    expect((await (await request.delete(`/api/sales/orders/${id}`)).json()).success).toBe(true);
    expect(await levels()).toEqual({ stock: 40, batches: 40 });
  });

  test('Oversell block: dili ma-deliver ug walay mausab', async ({ request }) => {
    await testQuery('UPDATE inventory_batches SET quantity_remaining = 0 WHERE product_id = ?', [P.id]);
    await testQuery('UPDATE pos_settings SET batch_costing_oversell_block = 1');
    try {
      const id = await order(request, { quantity: 4 });
      const res = await request.post(`/api/sales/orders/${id}/deliver`, { data: {} });
      expect(res.status()).toBe(400);
      expect(await levels()).toEqual({ stock: 40, batches: 0 });
    } finally {
      await testQuery('UPDATE pos_settings SET batch_costing_oversell_block = 0');
    }
  });
});
