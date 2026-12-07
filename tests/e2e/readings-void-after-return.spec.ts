import { test, expect } from '@playwright/test';
import { testQuery, resetPosState } from './helpers/db';

/**
 * A sale that was partly returned (Merchandise Credit) and THEN post-voided.
 *
 * The void drops the original sale out of every sales figure by its status, but
 * the return keeps its own pos_transactions row. The X-, Z- and Overall
 * readings summed returns by transaction_type alone, so they went on deducting a
 * refund from a sale they had already removed in full:
 *
 *   sale 300, return 100, void the sale  ->  net should not move; it read -100
 *
 * and the X-reading counted the voided sale TWICE in its VOID line (st.total is
 * repeated on both pos_transactions rows that share the sale_id).
 *
 * Setup: sale A 200 (stays), sale B 300 returned by 100 then voided.
 *   expected: net 200, returns 0, void 300, gross 500
 */

const TERMINAL_ID = 'test-terminal-1';
const ADMIN_UID = 'test-admin-uid';
const PRODUCT_ID = 'SEEDED-VOID-AFTER-RETURN';
const SHIFT_ID = 'shift-void-after-return';

async function cleanup() {
  await testQuery('DELETE FROM payment_details WHERE transaction_id IN (SELECT id FROM pos_transactions WHERE shift_id = ?)', [SHIFT_ID]);
  await testQuery('DELETE FROM inventory_batches WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM products WHERE id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM customer_payments WHERE customer_id = ?', ['CUST-CHARGE-RETURN']);
  await testQuery('DELETE FROM sales_invoices WHERE customer_id = ?', ['CUST-CHARGE-RETURN']);
  await testQuery('DELETE FROM customers WHERE id = ?', ['CUST-CHARGE-RETURN']);
}

test.describe('readings after a sale is returned and then voided', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await cleanup();
  });
  test.afterEach(async () => {
    await cleanup();
  });

  test('X-, Z- and Overall readings take the whole voided sale off, return included', async ({ request }) => {
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Void After Return', 100, 60, 50, 'SKU-VOID-AFTER-RETURN', 'Available', 'standard')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-void-after-return', ?, 'Piece', 1, 60, 100, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO inventory_batches
         (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type)
       VALUES ('batch-void-after-return', ?, CURDATE(), 50, 50, 60, 100, 'purchase')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES (?, ?, ?, 'active', NOW(), 0)`,
      [SHIFT_ID, ADMIN_UID, TERMINAL_ID]
    );

    const sell = async (quantity: number) => {
      const res = await request.post('/api/pos/checkout', {
        data: {
          items: [{ id: PRODUCT_ID, name: 'Void After Return', quantity, price: 100, discount: 0 }],
          customer: { id: 'walk-in' },
          paymentMethod: 'Cash',
          totalDue: quantity * 100,
          subtotal: quantity * 100,
          userId: ADMIN_UID,
          shiftId: SHIFT_ID,
          terminalId: TERMINAL_ID,
          amountTendered: quantity * 100,
          change: 0,
          payments: [{ method: 'Cash', amount: quantity * 100 }],
        },
      });
      const body = await res.json();
      expect(body.error, 'checkout returned an error').toBeUndefined();
      return body.data.saleId as string;
    };

    await sell(2); // A: 200, stays on the books
    const saleB = await sell(3); // B: 300

    const returned = await request.post('/api/sales/returns', {
      data: {
        saleId: saleB,
        items: [{ productId: PRODUCT_ID, productName: 'Void After Return', quantity: 1, price: 100 }],
        terminalId: TERMINAL_ID,
        userId: ADMIN_UID,
        shiftId: SHIFT_ID,
        reason: 'Merchandise Credit',
      },
    });
    expect((await returned.json()).success).toBe(true);

    const voided = await request.post('/api/pos/void-transaction', {
      data: { saleId: saleB, voidReason: 'customer changed mind', voidedByUserId: ADMIN_UID, voidedByName: 'Test Admin' },
    });
    expect((await voided.json()).success).toBe(true);

    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    // X-reading
    const xRes = await request.get(`/api/sales/x-reading?startDate=${ymd}&endDate=${ymd}`);
    const x = (await xRes.json()).data.find((r: any) => r.shiftId === SHIFT_ID);
    expect(x.netSales, 'X net').toBe(200);
    expect(x.returns, 'X returns: the return belonged to a sale that is now void').toBe(0);
    expect(x.voidAmount, 'X void: sale B once, not once per pos_transactions row').toBe(300);
    expect(x.grossSales, 'X gross').toBe(500);

    // Z-reading preview
    const zRes = await request.get(`/api/sales/z-reading?mode=current&terminalId=${TERMINAL_ID}`);
    const z = (await zRes.json()).data[0];
    expect(z.netSales, 'Z net').toBe(200);
    expect(z.returns, 'Z returns').toBe(0);
    expect(z.voidAmount, 'Z void').toBe(300);

    // Overall reading
    const oRes = await request.get(`/api/sales/overall-reading?terminalId=${TERMINAL_ID}&startDate=${ymd}&endDate=${ymd}`);
    const o = (await oRes.json()).data;
    expect(o.netSales, 'Overall net').toBe(200);
    expect(o.returnAmount, 'Overall returns').toBe(0);
    expect(o.voidAmount, 'Overall void').toBe(300);

    // End Shift summary: B was returned then voided, so the return is not a
    // Merchandise Credit line any more; the void is.
    const shift = (await (await request.get(`/api/pos/shifts?shiftId=${SHIFT_ID}`)).json()).data;
    expect(shift.merchandiseCredit, 'End Shift: return on a voided sale is not listed').toBe(0);
    expect(shift.postVoid, 'End Shift: Post Void').toBe(300);
    expect(shift.cashSales, 'End Shift: cash sales exclude the voided sale').toBe(200);
    expect(shift.merchandiseCreditSlip, 'no slip is held out: the return was on a voided sale').toBe(0);
    expect(shift.expectedCash, 'End Shift: expected cash is just the live cash sale').toBe(200);
    expect(x.cashInDrawer, 'X cash in drawer agrees with End Shift').toBe(200);
  });

  test('a return on a CHARGE sale lowers what the customer owes, and the breakdowns net returns', async ({ request }) => {
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Void After Return', 100, 60, 50, 'SKU-VOID-AFTER-RETURN', 'Available', 'standard')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-void-after-return', ?, 'Piece', 1, 60, 100, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO inventory_batches
         (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type)
       VALUES ('batch-void-after-return', ?, CURDATE(), 50, 50, 60, 100, 'purchase')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES (?, ?, ?, 'active', NOW(), 0)`,
      [SHIFT_ID, ADMIN_UID, TERMINAL_ID]
    );
    await testQuery('DELETE FROM customers WHERE id = ?', ['CUST-CHARGE-RETURN']);
    await testQuery("INSERT INTO customers (id, name, credit_limit) VALUES ('CUST-CHARGE-RETURN', 'Charge Return Customer', 0)");

    const charge = await request.post('/api/pos/checkout', {
      data: {
        items: [{ id: PRODUCT_ID, name: 'Void After Return', quantity: 3, price: 100, discount: 0 }],
        customer: { id: 'CUST-CHARGE-RETURN', name: 'Charge Return Customer' },
        paymentMethod: 'Charge', totalDue: 300, subtotal: 300,
        userId: ADMIN_UID, shiftId: SHIFT_ID, terminalId: TERMINAL_ID,
        amountTendered: 0, change: 0, payments: [{ method: 'Charge', amount: 300 }],
      },
    });
    const saleId = (await charge.json()).data.saleId as string;

    const returned = await request.post('/api/sales/returns', {
      data: {
        saleId, items: [{ productId: PRODUCT_ID, productName: 'Void After Return', quantity: 1, price: 100 }],
        terminalId: TERMINAL_ID, userId: ADMIN_UID, shiftId: SHIFT_ID, reason: 'Merchandise Credit',
      },
    });
    expect((await returned.json()).success).toBe(true);

    // The invoice is part-settled by the return, and the customer owes 200 — not 300.
    const inv: any[] = await testQuery(
      "SELECT total, amount_paid, status FROM sales_invoices WHERE customer_id = 'CUST-CHARGE-RETURN'"
    );
    expect([Number(inv[0].total), Number(inv[0].amount_paid), inv[0].status]).toEqual([300, 100, 'Partially Paid']);
    const balances = await (await request.get('/api/customers/balances')).json();
    const mine = balances.data.find((c: any) => c.id === 'CUST-CHARGE-RETURN');
    expect(Number(mine.balance)).toBe(200);

    // Voiding it afterwards cancels the invoice; the return credit is not paid back as account credit.
    const voided = await request.post('/api/pos/void-transaction', {
      data: { saleId, voidReason: 'test', voidedByUserId: ADMIN_UID, voidedByName: 'Test Admin' },
    });
    expect((await voided.json()).success).toBe(true);
    const cust: any[] = await testQuery("SELECT credit_balance FROM customers WHERE id = 'CUST-CHARGE-RETURN'");
    expect(Number(cust[0].credit_balance)).toBe(0);

    // A cash sale and a return on it: the per-terminal and per-cashier rows add up to the net.
    const cash = await request.post('/api/pos/checkout', {
      data: {
        items: [{ id: PRODUCT_ID, name: 'Void After Return', quantity: 2, price: 100, discount: 0 }],
        customer: { id: 'walk-in' }, paymentMethod: 'Cash', totalDue: 200, subtotal: 200,
        userId: ADMIN_UID, shiftId: SHIFT_ID, terminalId: TERMINAL_ID,
        amountTendered: 200, change: 0, payments: [{ method: 'Cash', amount: 200 }],
      },
    });
    const cashSale = (await cash.json()).data.saleId as string;
    await request.post('/api/sales/returns', {
      data: {
        saleId: cashSale, items: [{ productId: PRODUCT_ID, productName: 'Void After Return', quantity: 1, price: 100 }],
        terminalId: TERMINAL_ID, userId: ADMIN_UID, shiftId: SHIFT_ID, reason: 'Merchandise Credit',
      },
    });

    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const o = (await (await request.get(`/api/sales/overall-reading?terminalId=${TERMINAL_ID}&startDate=${ymd}&endDate=${ymd}`)).json()).data;
    expect(o.netSales).toBe(100);
    const sum = (rows: any[]) => Math.round(rows.reduce((a, r) => a + r.netSales, 0) * 100) / 100;
    expect(sum(o.terminals), 'Overall per-terminal rows add up to net').toBe(o.netSales);
    expect(sum(o.cashiers), 'Overall per-cashier rows add up to net').toBe(o.netSales);

    const z = (await (await request.get(`/api/sales/z-reading?mode=current&terminalId=${TERMINAL_ID}`)).json()).data[0];
    const zSum = Math.round(z.cashierBreakdown.reduce((a: number, r: any) => a + r.salesTotal, 0) * 100) / 100;
    expect(zSum, 'Z cashier breakdown adds up to net').toBe(z.netSales);

    // End Shift summary: the live cash sale's return is the Merchandise Credit
    // (the charge sale's was voided with it), and the charge sale is the Post Void.
    const shift = (await (await request.get(`/api/pos/shifts?shiftId=${SHIFT_ID}`)).json()).data;
    expect(shift.merchandiseCredit, 'End Shift: Merchandise Credit').toBe(100);
    expect(shift.postVoid, 'End Shift: Post Void').toBe(300);
    // The slip is spent later, so its value is held out of the drawer: 200 cash sale - 100 slip.
    expect(shift.merchandiseCreditSlip, 'End Shift: slip held out').toBe(100);
    expect(shift.expectedCash, 'End Shift: expected cash less the slip').toBe(100);
    const xr = (await (await request.get(`/api/sales/x-reading?startDate=${ymd}&endDate=${ymd}`)).json()).data.find((r: any) => r.shiftId === SHIFT_ID);
    expect(xr.cashInDrawer, 'X-reading agrees with End Shift').toBe(100);
    expect(xr.merchandiseCreditSlip, 'X-reading reports the slip line so Cash In Drawer foots').toBe(100);
    expect(z.cashInDrawer, 'Z-reading agrees with End Shift').toBe(100);
    expect(o.cashInDrawer, 'Overall reading agrees with End Shift').toBe(100);
  });

  test('a slip never takes the expected cash below what the cash sales could hold (no negative Expected Transfer)', async ({ request }) => {
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Void After Return', 100, 60, 50, 'SKU-VOID-AFTER-RETURN', 'Available', 'standard')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-void-after-return', ?, 'Piece', 1, 60, 100, 1)`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO inventory_batches
         (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type)
       VALUES ('batch-void-after-return', ?, CURDATE(), 50, 50, 60, 100, 'purchase')`,
      [PRODUCT_ID]
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES (?, ?, ?, 'active', NOW(), 0)`,
      [SHIFT_ID, ADMIN_UID, TERMINAL_ID]
    );
    await testQuery('DELETE FROM customers WHERE id = ?', ['CUST-CHARGE-RETURN']);
    await testQuery("INSERT INTO customers (id, name, credit_limit) VALUES ('CUST-CHARGE-RETURN', 'Charge Return Customer', 0)");

    // A Charge sale: no cash taken. Returning part of it issues a slip, but there
    // is no cash sale for that slip to have been spent against.
    const charge = await request.post('/api/pos/checkout', {
      data: {
        items: [{ id: PRODUCT_ID, name: 'Void After Return', quantity: 3, price: 100, discount: 0 }],
        customer: { id: 'CUST-CHARGE-RETURN', name: 'Charge Return Customer' },
        paymentMethod: 'Charge', totalDue: 300, subtotal: 300,
        userId: ADMIN_UID, shiftId: SHIFT_ID, terminalId: TERMINAL_ID,
        amountTendered: 0, change: 0, payments: [{ method: 'Charge', amount: 300 }],
      },
    });
    const saleId = (await charge.json()).data.saleId as string;
    await request.post('/api/sales/returns', {
      data: {
        saleId, items: [{ productId: PRODUCT_ID, productName: 'Void After Return', quantity: 1, price: 100 }],
        terminalId: TERMINAL_ID, userId: ADMIN_UID, shiftId: SHIFT_ID, reason: 'Merchandise Credit',
      },
    });

    const shift = (await (await request.get(`/api/pos/shifts?shiftId=${SHIFT_ID}`)).json()).data;
    expect(shift.merchandiseCredit, 'the Merchandise Credit is still reported').toBe(100);
    expect(shift.cashSales).toBe(0);
    expect(shift.merchandiseCreditSlip, 'but nothing is held out of a drawer that took no cash').toBe(0);
    expect(shift.expectedCash, 'Expected Transfer is never negative').toBe(0);

    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const x = (await (await request.get(`/api/sales/x-reading?startDate=${ymd}&endDate=${ymd}`)).json()).data.find((r: any) => r.shiftId === SHIFT_ID);
    expect(x.cashInDrawer, 'X-reading cash in drawer is not negative').toBe(0);
    const z = (await (await request.get(`/api/sales/z-reading?mode=current&terminalId=${TERMINAL_ID}`)).json()).data[0];
    expect(z.cashInDrawer, 'Z-reading cash in drawer is not negative').toBe(0);
  });
});
