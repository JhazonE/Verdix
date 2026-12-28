import { test, expect } from '@playwright/test';
import { testQuery, resetPosState } from './helpers/db';

/**
 * POST /api/pos/checkout — API-level regression test, no POS UI involved.
 *
 * Exists because a refactor (commit 17a70fd) left an ambiguous
 * `markup_percentage` column in checkout's loyalty query (both `products` and
 * `categories` carry that column), so EVERY checkout threw ER_NON_UNIQ_ERROR
 * inside withTransaction and rolled back with a 500. The UI-driven checkout
 * specs could not see it because they were already failing earlier, in the
 * unrelated addProductBySku helper. This spec posts a realistic cart straight
 * at the route so a broken checkout can never hide behind a broken UI helper
 * again.
 */

const TERMINAL_ID = 'test-terminal-1';
const ADMIN_UID = 'test-admin-uid';
const PRODUCT_ID = 'SEEDED-CHECKOUT-PRODUCT';
const CATEGORY_NAME = 'SEEDED-CHECKOUT-CATEGORY';

async function cleanup() {
  await testQuery('DELETE FROM payment_details WHERE transaction_id IN (SELECT id FROM pos_transactions WHERE shift_id = ?)', ['shift-checkout-api']);
  await testQuery('DELETE FROM inventory_batches WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM products WHERE id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM categories WHERE name = ?', [CATEGORY_NAME]);
}

test.describe('POST /api/pos/checkout', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await cleanup();
  });

  test.afterEach(async () => {
    await cleanup();
  });

  test('a plain cash sale commits: 200, sale_items row written, stock deducted', async ({ request }) => {
    // The product sits in a real category so the loyalty query's
    // products ⋈ categories join is exercised with BOTH markup_percentage
    // columns populated — the exact shape that made the bare column ambiguous.
    await testQuery(
      'INSERT INTO categories (id, name, markup_percentage) VALUES (?, ?, 10)',
      ['cat-seeded-checkout', CATEGORY_NAME]
    );
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type, category, markup_percentage)
       VALUES (?, 'Checkout Test Product', 40, 25, 10, 'SKU-SEEDED-CHECKOUT', 'Available', 'standard', ?, 20)`,
      [PRODUCT_ID, CATEGORY_NAME]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-base-seeded-checkout', ?, 'Piece', 1, 25, 40, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO inventory_batches
         (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type)
       VALUES ('batch-seeded-checkout', ?, CURDATE(), 10, 10, 25, 40, 'purchase')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES ('shift-checkout-api', ?, ?, 'active', NOW(), 0)`,
      [ADMIN_UID, TERMINAL_ID]
    );

    const res = await request.post('/api/pos/checkout', {
      data: {
        items: [{ id: PRODUCT_ID, name: 'Checkout Test Product', quantity: 2, price: 40, discount: 0 }],
        customer: { id: 'walk-in' },
        paymentMethod: 'Cash',
        totalDue: 80,
        subtotal: 80,
        userId: ADMIN_UID,
        shiftId: 'shift-checkout-api',
        terminalId: TERMINAL_ID,
        amountTendered: 100,
        change: 20,
        payments: [{ method: 'Cash', amount: 100 }],
      },
    });

    const body = await res.json();
    expect(body.error, 'checkout returned an error').toBeUndefined();
    expect(res.status()).toBe(200);
    expect(body.success).toBe(true);

    const saleItems: any[] = await testQuery(
      'SELECT product_id, quantity FROM sale_items WHERE sale_id = ?',
      [body.data.saleId]
    );
    expect(saleItems).toHaveLength(1);
    expect(saleItems[0].product_id).toBe(PRODUCT_ID);
    expect(Number(saleItems[0].quantity)).toBe(2);

    const product: any[] = await testQuery('SELECT stock FROM products WHERE id = ?', [PRODUCT_ID]);
    expect(Number(product[0].stock)).toBe(8);
  });

  // RA 10699: NAAC is a discount, not a VAT exemption. Its book used to show the
  // VAT of the undiscounted price and gross / 1.12 as "VAT Exempt Sales".
  test('an NAAC sale stays VAT-able, and its sales book shows no VAT-exempt sales', async ({ request }) => {
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Checkout Test Product', 112, 25, 10, 'SKU-SEEDED-CHECKOUT', 'Available', 'standard')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-base-seeded-checkout', ?, 'Piece', 1, 25, 112, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES ('shift-checkout-api', ?, ?, 'active', NOW(), 0)`,
      [ADMIN_UID, TERMINAL_ID]
    );

    const res = await request.post('/api/pos/checkout', {
      data: {
        items: [{
          id: PRODUCT_ID, name: 'Checkout Test Product', quantity: 1, price: 112,
          discount: 20, discountType: 'naac', taxType: 'VAT',
          discountIdNumber: 'NAAC-0001', discountHolderName: 'Pedro Athlete',
        }],
        customer: { id: 'walk-in' },
        paymentMethod: 'Cash',
        totalDue: 89.6, subtotal: 112, discountAmount: 22.4, taxAmount: 9.6,
        userId: ADMIN_UID, shiftId: 'shift-checkout-api', terminalId: TERMINAL_ID,
        amountTendered: 89.6, change: 0,
        payments: [{ method: 'Cash', amount: 89.6 }],
      },
    });
    const body = await res.json();
    expect(body.error, 'checkout returned an error').toBeUndefined();

    const lines: any[] = await testQuery(
      'SELECT vat_exemption, discount_amount, line_total, tax_type FROM pos_transaction_items WHERE pos_transaction_id = ?',
      [body.data.posTransId]
    );
    expect(lines.map(l => [Number(l.vat_exemption), Number(l.discount_amount), Number(l.line_total), l.tax_type]))
      .toEqual([[0, 22.4, 89.6, 'VAT']]);

    const [{ today }]: any[] = await testQuery("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
    const bir = await (await request.get(`/api/sales/bir-summary?startDate=${today}&endDate=${today}`)).json();
    const book = bir.data.naacBook.find((r: any) => r.idNumber === 'NAAC-0001');
    // The VAT is the 12% inside what was paid (89.60 = 80.00 + 9.60).
    expect([book.salesInclusiveVat, book.vatAmount, book.vatExemptSales, book.discountAmount, book.netSales])
      .toEqual([112, 9.6, 0, 22.4, 89.6]);
  });

  test('a senior citizen sale files VAT removal and discount separately, and the readings foot', async ({ request }) => {
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Checkout Test Product', 112, 25, 10, 'SKU-SEEDED-CHECKOUT', 'Available', 'standard')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-base-seeded-checkout', ?, 'Piece', 1, 25, 112, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES ('shift-checkout-api', ?, ?, 'active', NOW(), 0)`,
      [ADMIN_UID, TERMINAL_ID]
    );

    const sale = (totalDue: number) => request.post('/api/pos/checkout', {
      data: {
        items: [{
          id: PRODUCT_ID, name: 'Checkout Test Product', quantity: 1, price: 112,
          discount: 20, discountType: 'senior', taxType: 'VAT',
          discountIdNumber: 'SC-0001', discountHolderName: 'Juan Senior',
        }],
        customer: { id: 'walk-in' },
        paymentMethod: 'Cash',
        totalDue, subtotal: 112, discountAmount: 20, taxAmount: 0,
        userId: ADMIN_UID, shiftId: 'shift-checkout-api', terminalId: TERMINAL_ID,
        amountTendered: totalDue, change: 0,
        payments: [{ method: 'Cash', amount: totalDue }],
      },
    });

    // A till still computing the old way must not file a mismatched sale.
    const stale = await sale(89.6);
    expect(stale.ok()).toBe(false);

    const res = await sale(80);
    const body = await res.json();
    expect(body.error, 'checkout returned an error').toBeUndefined();

    const lines: any[] = await testQuery(
      'SELECT vat_exemption, discount_amount, line_total, tax_type FROM pos_transaction_items WHERE pos_transaction_id = ?',
      [body.data.posTransId]
    );
    expect(lines.map(l => [Number(l.vat_exemption), Number(l.discount_amount), Number(l.line_total), l.tax_type]))
      .toEqual([[12, 20, 80, 'VAT_EXEMPT']]);

    const saleItems: any[] = await testQuery('SELECT price, line_total FROM sale_items WHERE sale_id = ?', [body.data.saleId]);
    expect([Number(saleItems[0].price), Number(saleItems[0].line_total)]).toEqual([80, 80]);

    // Reprint source carries the filed figures.
    const recent = await (await request.get('/api/pos/recent-sales')).json();
    const filed = recent.data.find((s: any) => s.id === body.data.saleId);
    expect([filed.items[0].vatExemption, filed.items[0].discount, filed.items[0].discountType])
      .toEqual([12, 20, 'senior']);

    const [{ today }]: any[] = await testQuery("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
    const bir = await (await request.get(`/api/sales/bir-summary?startDate=${today}&endDate=${today}`)).json();
    const book = bir.data.seniorBook.find((r: any) => r.idNumber === 'SC-0001');
    expect([book.salesInclusiveVat, book.vatAmount, book.vatExemptSales, book.discountAmount, book.netSales])
      .toEqual([112, 12, 100, 20, 80]);
    const day = bir.data.dailySummary[0];
    expect(day.vatAdjSenior).toBe(12);
    expect(day.grossSales - day.totalDeductions - day.vatAdjSenior).toBeCloseTo(day.netSales, 2);

    const z = await (await request.get(`/api/sales/z-reading?mode=current&terminalId=${TERMINAL_ID}`)).json();
    const zd = z.data[0];
    expect(zd.vatAdjustment).toBe(12);
    // No reading filed yet on this terminal: the period starts at its first sale.
    expect(zd.intervalStartDate).toBeTruthy();
    expect(zd.grossSales - zd.discounts - zd.vatAdjustment - zd.returns - (zd.voidAmount || 0)).toBeCloseTo(zd.netSales, 2);

    const tax = await (await request.get(`/api/sales/by-tax-type?startDate=${today}&endDate=${today}`)).json();
    expect(tax.success).toBe(true);
    const overall = await request.get(`/api/sales/overall-reading?terminalId=${TERMINAL_ID}`);
    expect(overall.status()).toBe(200);
    const x = await request.get(`/api/sales/x-reading?shiftId=shift-checkout-api`);
    expect(x.status()).toBe(200);
  });

  test('a return puts its VAT on the Z-reading, in preview, when filed and on reprint', async ({ request }) => {
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Checkout Test Product', 112, 25, 10, 'SKU-SEEDED-CHECKOUT', 'Available', 'standard')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-base-seeded-checkout', ?, 'Piece', 1, 25, 112, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES ('shift-checkout-api', ?, ?, 'active', NOW(), 0)`,
      [ADMIN_UID, TERMINAL_ID]
    );
    const wipe = async () => {
      await testQuery('DELETE FROM z_readings WHERE terminal_id = ?', [TERMINAL_ID]);
      await testQuery('UPDATE pos_terminals SET business_date_locked_at = NULL WHERE id = ?', [TERMINAL_ID]);
    };
    await wipe();
    try {
      const sale = await (await request.post('/api/pos/checkout', {
        data: {
          items: [{ id: PRODUCT_ID, name: 'Checkout Test Product', quantity: 2, price: 112, discount: 0, taxType: 'VAT' }],
          customer: { id: 'walk-in' }, paymentMethod: 'Cash', totalDue: 224, subtotal: 224,
          userId: ADMIN_UID, shiftId: 'shift-checkout-api', terminalId: TERMINAL_ID,
          amountTendered: 224, change: 0, payments: [{ method: 'Cash', amount: 224 }],
        },
      })).json();
      expect(sale.error, 'checkout returned an error').toBeUndefined();

      const returned = await (await request.post('/api/sales/returns', {
        data: {
          saleId: sale.data.saleId,
          items: [{ productId: PRODUCT_ID, productName: 'Checkout Test Product', quantity: 1, price: 112 }],
          terminalId: TERMINAL_ID, userId: ADMIN_UID, shiftId: 'shift-checkout-api',
        },
      })).json();
      expect(returned.error, 'return failed').toBeUndefined();

      const url = `/api/sales/z-reading?mode=current&terminalId=${TERMINAL_ID}`;
      const preview = (await (await request.get(url)).json()).data[0];
      expect(preview.vatOnReturns).toBe(12);
      expect(preview.vatAdjustment).toBe(0);
      expect(preview.grossSales - preview.discounts - preview.returns - preview.vatAdjustment).toBeCloseTo(preview.netSales, 2);

      const filed = await (await request.post('/api/sales/z-reading', { data: { terminalId: TERMINAL_ID } })).json();
      expect(filed.error, 'filing failed').toBeUndefined();
      expect(filed.data[0].vatOnReturns).toBe(12);
      expect(filed.data[0].intervalStartDate).toBeTruthy();

      const history = await (await request.get(`/api/sales/z-reading?terminalId=${TERMINAL_ID}`)).json();
      expect(history.data[0].vatOnReturns).toBe(12);
    } finally {
      await wipe();
    }
  });

  test('the invoice buyer is kept on the customer record and filed with the sale', async ({ request }) => {
    const customerId = 'cust-buyer-e2e';
    const dropCustomer = () => testQuery('DELETE FROM customers WHERE id = ?', [customerId]);
    await dropCustomer();
    try {
      const created = await (await request.post('/api/customers', {
        data: {
          customerId, name: 'ACME Buyer E2E', contactNumber: '0917', active: true, loyaltyPoints: 0,
          discount: 0, creditLimit: 0, billingAddress: 'Billing Rd 5', tin: '123-456-789-000', businessStyle: 'Retail',
        },
      })).json();
      expect(created.error, 'creating the customer failed').toBeUndefined();

      const listed = await (await request.get('/api/customers?search=ACME%20Buyer%20E2E')).json();
      expect([listed.data[0].tin, listed.data[0].businessStyle]).toEqual(['123-456-789-000', 'Retail']);

      await request.put(`/api/customers/${customerId}`, { data: { businessStyle: 'Wholesale' } });
      const one = await (await request.get(`/api/customers/${customerId}`)).json();
      expect([one.data.tin, one.data.business_style]).toEqual(['123-456-789-000', 'Wholesale']);

      await testQuery(
        `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
         VALUES (?, 'Checkout Test Product', 112, 25, 10, 'SKU-SEEDED-CHECKOUT', 'Available', 'standard')`,
        [PRODUCT_ID]
      );
      await testQuery(
        `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
         VALUES ('psu-base-seeded-checkout', ?, 'Piece', 1, 25, 112, 1)`,
        [PRODUCT_ID]
      );
      await testQuery(
        `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
         VALUES ('shift-checkout-api', ?, ?, 'active', NOW(), 0)`,
        [ADMIN_UID, TERMINAL_ID]
      );
      const sell = async (extra: Record<string, unknown>) => {
        const body = await (await request.post('/api/pos/checkout', {
          data: {
            items: [{ id: PRODUCT_ID, name: 'Checkout Test Product', quantity: 1, price: 112, discount: 0, taxType: 'VAT' }],
            customer: { id: 'walk-in' }, paymentMethod: 'Cash', totalDue: 112, subtotal: 112,
            userId: ADMIN_UID, shiftId: 'shift-checkout-api', terminalId: TERMINAL_ID,
            amountTendered: 112, change: 0, payments: [{ method: 'Cash', amount: 112 }],
            ...extra,
          },
        })).json();
        expect(body.error, 'checkout returned an error').toBeUndefined();
        return body.data.saleId as string;
      };
      const filedBuyer = async (saleId: string) => {
        const [row]: any[] = await testQuery(
          'SELECT buyer_name, buyer_address, buyer_tin, buyer_business_style FROM sales_transactions WHERE id = ?', [saleId]
        );
        return [row.buyer_name, row.buyer_address, row.buyer_tin, row.buyer_business_style];
      };

      // A walk-in who asked for an invoice in their own name.
      const typed = await sell({ buyer: { name: ' Typed Buyer ', tin: '999-000-111', address: '', businessStyle: '' } });
      expect(await filedBuyer(typed)).toEqual(['Typed Buyer', null, '999-000-111', null]);

      // A till that sends no buyer files what the customer object carries.
      const fromRecord = await sell({ customer: { id: customerId, name: 'ACME Buyer E2E', billingAddress: 'Billing Rd 5', tin: '123-456-789-000', businessStyle: 'Wholesale' } });
      expect(await filedBuyer(fromRecord)).toEqual(['ACME Buyer E2E', 'Billing Rd 5', '123-456-789-000', 'Wholesale']);

      const anonymous = await sell({});
      expect(await filedBuyer(anonymous)).toEqual([null, null, null, null]);

      const recent = await (await request.get('/api/pos/recent-sales')).json();
      const find = (id: string) => recent.data.find((s: any) => s.id === id);
      expect(find(typed).buyer).toEqual({ name: 'Typed Buyer', address: '', tin: '999-000-111', businessStyle: '' });
      expect(find(anonymous).buyer ?? null).toBeNull();
    } finally {
      await dropCustomer();
    }
  });

  test('a filed Z-reading reports where its period began', async ({ request }) => {
    const terminal = 'test-zperiod-terminal';
    const wipe = () => testQuery('DELETE FROM z_readings WHERE terminal_id = ?', [terminal]);
    await wipe();
    try {
      for (const [number, at] of [['ZP-1', '2026-01-01 21:15:00'], ['ZP-2', '2026-01-02 22:00:00']]) {
        await testQuery('INSERT INTO z_readings (reading_number, report_date, terminal_id) VALUES (?, ?, ?)', [number, at, terminal]);
      }
      const res = await (await request.get(`/api/sales/z-reading?terminalId=${terminal}`)).json();
      const byId = Object.fromEntries(res.data.map((r: any) => [r.id, r]));
      expect(new Date(byId['ZP-2'].intervalStartDate).getTime()).toBe(new Date(byId['ZP-1'].reportDate).getTime());
      // The first reading of a terminal with no transactions has no known start.
      expect(byId['ZP-1'].intervalStartDate).toBeNull();
    } finally {
      await wipe();
    }
  });
});
