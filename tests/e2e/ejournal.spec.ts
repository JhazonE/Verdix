import { test, expect, type APIRequestContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { testQuery, resetPosState } from './helpers/db';

/**
 * BIR e-journal: a text copy of every document dispensed in the day, rendered
 * the way it was printed.
 */

const TERMINAL_ID = 'test-terminal-1';
const ADMIN_UID = 'test-admin-uid';
const PRODUCT_ID = 'SEEDED-EJOURNAL-PRODUCT';
const SHIFT_ID = 'shift-ejournal';

async function cleanup() {
  await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM products WHERE id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM z_readings');
  await testQuery('DELETE FROM x_readings');
  await testQuery(
    `UPDATE pos_terminals SET business_date_locked_at = NULL, min_number = NULL, serial_number = NULL,
       accreditation_no = NULL, permit_no = NULL`,
  );
}

async function ok(response: Awaited<ReturnType<APIRequestContext['post']>>) {
  const body = await response.json();
  expect(body.error, 'API returned an error').toBeUndefined();
  return body;
}

test.describe('E-journal', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await cleanup();
    await testQuery(
      `UPDATE pos_terminals SET min_number = 'MIN-T1', serial_number = 'SN-T1',
         accreditation_no = 'ACCR-T1', permit_no = 'PTU-T1' WHERE id = ?`,
      [TERMINAL_ID],
    );
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'Journal Soap', 112, 25, 50, 'SKU-EJOURNAL', 'Available', 'standard')`,
      [PRODUCT_ID],
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-base-ejournal', ?, 'Piece', 1, 25, 112, 1)`,
      [PRODUCT_ID],
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES (?, ?, ?, 'active', NOW(), 0)`,
      [SHIFT_ID, ADMIN_UID, TERMINAL_ID],
    );
  });

  test.afterEach(cleanup);

  test('the day\'s files copy every invoice, slip and reading as printed', async ({ request }) => {
    test.setTimeout(240_000);

    const sell = async (item: Record<string, unknown>, totalDue: number, tendered = totalDue, extra = {}) =>
      (await ok(await request.post('/api/pos/checkout', {
        data: {
          items: [{ id: PRODUCT_ID, name: 'Journal Soap', price: 112, quantity: 1, discount: 0, ...item }],
          customer: { id: 'walk-in' },
          paymentMethod: 'Cash',
          totalDue, subtotal: totalDue,
          userId: ADMIN_UID, shiftId: SHIFT_ID, terminalId: TERMINAL_ID,
          amountTendered: tendered, change: tendered - totalDue,
          payments: [{ method: 'Cash', amount: tendered }],
          ...extra,
        },
      }))).data;

    const senior = await sell(
      { discount: 20, discountType: 'senior', taxType: 'VAT', discountIdNumber: 'SC-0001', discountHolderName: 'Juan Senior' },
      80, 100,
      { buyer: { name: 'Juan Buyer', address: 'Mabolo', tin: '999-888-777-000' } },
    );
    const returned = await sell({ quantity: 2 }, 224);
    const voided = await sell({ quantity: 3 }, 336);

    const credit = (await ok(await request.post('/api/sales/returns', {
      data: {
        saleId: returned.saleId, userId: ADMIN_UID, terminalId: TERMINAL_ID, shiftId: SHIFT_ID,
        items: [{ productId: PRODUCT_ID, productName: 'Journal Soap', quantity: 1, price: 112 }],
      },
    }))).data;
    const exchange = (await ok(await request.post('/api/sales/exchanges', {
      data: {
        saleId: returned.saleId, userId: ADMIN_UID, terminalId: TERMINAL_ID, shiftId: SHIFT_ID,
        returnItem: { productId: PRODUCT_ID, productName: 'Journal Soap', quantity: 1, price: 112 },
        newItem: { productId: PRODUCT_ID, productName: 'Journal Soap', quantity: 1, price: 112 },
      },
    }))).data;
    const [{ today }]: any[] = await testQuery("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
    const save = async () => ok(await request.post('/api/sales/ejournal/save', { data: { date: today, terminalId: TERMINAL_ID } }));
    const voidFile = (await save()).files.find((f: string) => f.includes('voided_'))!;
    await ok(await request.post('/api/pos/void-transaction', {
      data: { saleId: voided.saleId, voidReason: 'Wrong quantity', voidedByUserId: ADMIN_UID },
    }));
    // A void refreshes the files on its own, with no manual save.
    await expect.poll(() => readFileSync(voidFile, 'utf8'), { timeout: 20_000 }).toContain('Wrong quantity');

    // End of shift files the X-reading the way the POS does.
    const x = (await (await request.get(`/api/sales/x-reading?shiftId=${SHIFT_ID}&limit=1`)).json()).data[0];
    await ok(await request.post('/api/sales/x-reading', {
      data: { ...x, readingNumber: 'X-EJ-1', shiftStatus: 'completed', readingData: x },
    }));
    await ok(await request.post('/api/sales/z-reading', { data: { terminalId: TERMINAL_ID, cashierName: 'Test Admin' } }));

    const saved = await save();
    const file = (name: string) =>
      readFileSync(saved.files.find((f: string) => f.includes(`${name}_`))!, 'utf8').replace(/[ \t]+/g, ' ');

    const [{ si }]: any[] = await testQuery('SELECT si_number AS si FROM sales_transactions WHERE id = ?', [senior.saleId]);
    const invoices = file('sales-invoices');
    // Every issued invoice, so the series has no gaps: three sales and the exchange's.
    expect(invoices.match(/SI NO\.: \d{6}/g)).toHaveLength(4);
    for (const text of [
      `SI NO.: ${si}`, 'MIN: MIN-T1', 'S/N: SN-T1', 'ACCR NO: ACCR-T1', 'PTU NO: PTU-T1',
      'Juan Buyer', '999-888-777-000', 'SUBTOTAL: 112.00', 'Less VAT: -12.00', 'Discount: -20.00',
      'AMOUNT DUE: 80.00', 'CASH: 100.00', 'CHANGE: 20.00', 'SENIOR CITIZEN DISCOUNT', 'SC-0001',
      'VAT-EXEMPT SALES 80.00',
      // The invoice as issued, not what is left after the return and exchange.
      'AMOUNT DUE: 224.00', 'CASH: 224.00',
      '*** THIS INVOICE WAS LATER VOIDED', 'AMOUNT DUE: 336.00',
    ]) expect(invoices).toContain(text);
    expect(invoices).not.toContain('REPRINT');

    const voids = file('voided');
    for (const text of ['VOID SLIP', 'TOTAL VOIDED: 336.00', 'Wrong quantity', 'MIN: MIN-T1']) {
      expect(voids).toContain(text);
    }

    // The APIs hand the POS the issuing terminal's numbers to print.
    for (const slip of [credit, exchange]) {
      expect(slip.terminal).toEqual({
        terminalMin: 'MIN-T1', terminalSerialNumber: 'SN-T1',
        terminalAccreditationNo: 'ACCR-T1', terminalPermitNo: 'PTU-T1',
      });
    }
    const [{ returnedSi }]: any[] = await testQuery(
      'SELECT si_number AS returnedSi FROM sales_transactions WHERE id = ?', [returned.saleId]);
    const credits = file('merchandise-credits');
    for (const text of ['MERCHANDISE CREDIT SLIP', credit.mcNumber, 'EXCHANGE SLIP', exchange.mcNumber, exchange.siNumber]) {
      expect(credits).toContain(text);
    }
    expect(credits).toContain(`Ref SI NO.: ${returnedSi}`);
    // Both slips carry the numbers of the terminal that issued them.
    for (const line of [/MIN: MIN-T1/g, /ACCR NO: ACCR-T1/g, /PTU NO: PTU-T1/g]) {
      expect(credits.match(line)).toHaveLength(2);
    }

    const xText = file('x-readings');
    for (const text of ['X-READING REPORT', 'MIN: MIN-T1', 'PAYMENTS RECEIVED', 'CASH DENOMINATIONS', 'SHORT/OVER:']) {
      expect(xText).toContain(text);
    }

    const zText = file('z-reading');
    for (const text of ['Z-READING REPORT', 'MIN: MIN-T1', 'ACCR NO: ACCR-T1', 'Previous Sales:', 'DISCOUNT SUMMARY', 'Reset Counter No.']) {
      expect(zText).toContain(text);
    }
  });
});
