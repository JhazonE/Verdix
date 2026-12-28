import { test, expect } from '@playwright/test';
import { testQuery } from './helpers/db';
import { SO_CUSTOMER } from './fixtures/test-data';

/**
 * Ang service nga linya sa back-office invoice kinahanglan mo-record sa cost sa
 * panahon sa pagbaligya. Kaniadto NULL kini, mao nga ang pag-usab sa cost sa
 * service mo-usab sa profit sa daan nga invoices.
 */
const WITH_COST = { id: 'E2E-INVSVC-COST', name: 'E2E Invoice Service' };
const NO_COST = { id: 'E2E-INVSVC-NOCOST', name: 'E2E Invoice Service No Cost' };

const base = {
  customer: { id: SO_CUSTOMER.id, name: SO_CUSTOMER.name },
  items: [WITH_COST, NO_COST].map((product) => ({ product, quantity: 2, price: 500, vatable: false })),
};

const costs = async (invoiceId: string) => {
  const rows: any = await testQuery(
    'SELECT product_id, cost_at_sale FROM sales_invoice_items WHERE sales_invoice_id = ?', [invoiceId]);
  return Object.fromEntries(rows.map((r: any) => [r.product_id, r.cost_at_sale === null ? null : Number(r.cost_at_sale)]));
};
const expected = { [WITH_COST.id]: 200, [NO_COST.id]: null };

test.describe('Service cost sa back-office invoice', () => {
  test.beforeEach(async () => {
    test.setTimeout(120_000);
    for (const [p, cost] of [[WITH_COST, 200], [NO_COST, null]] as const) {
      await testQuery(
        `INSERT INTO products (id, name, description, sku, stock, price, cost, unit_of_measure, type)
         VALUES (?, ?, 'E2E', ?, 0, 500, ?, 'Service', 'service')
         ON DUPLICATE KEY UPDATE cost = VALUES(cost)`,
        [p.id, p.name, p.id, cost]);
    }
  });

  test('Add Invoice: ang cost ma-record ug dili mausab', async ({ request }) => {
    const body = await (await request.post('/api/sales', {
      data: { ...base, invoiceDate: '2026-12-28', dueDate: '2026-12-28', paymentMethod: 'Charge' },
    })).json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    expect(await costs(body.data.id)).toEqual(expected);

    await testQuery('UPDATE products SET cost = 350 WHERE id = ?', [WITH_COST.id]);
    expect(await costs(body.data.id)).toEqual(expected);
  });

  test('Invoice gikan sa Sales Order: ang cost ma-record', async ({ request }) => {
    const order = await (await request.post('/api/sales/orders', {
      data: { ...base, orderDate: '2026-12-28', deliveryDate: '2026-12-28', paymentMethod: 'CASH', status: 'Pending' },
    })).json();
    expect(order.success, JSON.stringify(order)).toBe(true);
    const orderId = order.data.id;
    const deliver = await (await request.post(`/api/sales/orders/${orderId}/deliver`, { data: {} })).json();
    expect(deliver.success, JSON.stringify(deliver)).toBe(true);
    const inv = await (await request.post('/api/sales/invoices', { data: { orderId } })).json();
    expect(inv.success, JSON.stringify(inv)).toBe(true);
    expect(await costs(inv.data.id)).toEqual(expected);
  });
});
