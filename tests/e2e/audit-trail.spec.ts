import { test, expect, type APIResponse } from '@playwright/test';
import { testQuery, resetPosState } from './helpers/db';
import { seedSession, DEFAULT_ADMIN } from './helpers/auth';
import { EDITABLE_PRODUCT } from './fixtures/test-data';

/**
 * BIR audit trail: the route that does the thing writes the entry, with old and
 * new values for changes, whether or not a browser asks it to.
 */

const TERMINAL_ID = 'test-terminal-1';
const ADMIN_UID = 'test-admin-uid';
const PRODUCT_ID = 'SEEDED-AUDIT-PRODUCT';
const ACTOR = { cookie: `audit_actor=${ADMIN_UID}` };

async function ok(response: APIResponse) {
  const body = await response.json();
  expect(body.error, `API returned an error from ${response.url()}`).toBeUndefined();
  return body;
}

type Row = {
  action: string; module: string; user_uid: string; user_name: string;
  description: string; reference_id: string | null; source: string; changes: any;
};

const logs = async (action?: string): Promise<Row[]> => {
  const rows: Row[] = await testQuery(
    `SELECT action, module, user_uid, user_name, description, reference_id, source, changes
       FROM user_activity_logs ${action ? 'WHERE action = ?' : ''} ORDER BY created_at`,
    action ? [action] : [],
  );
  return rows.map((r) => ({ ...r, changes: typeof r.changes === 'string' ? JSON.parse(r.changes) : r.changes }));
};

async function cleanup() {
  await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM products WHERE id = ?', [PRODUCT_ID]);
  await testQuery("DELETE FROM pos_terminals WHERE name LIKE 'Audit Terminal%'");
  await testQuery('DELETE FROM cash_transfers');
  await testQuery('DELETE FROM z_readings');
  await testQuery('DELETE FROM x_readings');
  await testQuery('UPDATE pos_terminals SET business_date_locked_at = NULL');
}

test.describe('Audit trail', () => {
  test.beforeEach(async ({ request }) => {
    await resetPosState();
    await cleanup();
    await ok(await request.get('/api/user-activity-logs')); // creates the table
    await testQuery('DELETE FROM user_activity_logs');
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type, description, brand, category, unit_of_measure, warehouse_id, barcode)
       VALUES (?, 'Audit Soap', 112, 25, 50, 'SKU-AUDIT', 'Available', 'standard', 'Audit trail test', ?, ?, ?, 'wh-test', '48000000AUDIT')`,
      [PRODUCT_ID, EDITABLE_PRODUCT.brand, EDITABLE_PRODUCT.category, EDITABLE_PRODUCT.unitOfMeasure],
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, barcode, factor, cost, price, is_base)
       VALUES ('psu-base-audit', ?, 'Piece', '48000000AUDIT', 1, 25, 112, 1)`,
      [PRODUCT_ID],
    );
  });

  // The back-office void is gated on a permission the seeded admin type lacks.
  test.beforeAll(async () => {
    await testQuery(
      "INSERT IGNORE INTO user_type_permissions (id, user_type_id, permission) VALUES ('ut-admin-audit-void', 'ut-admin', 'void_invoices')",
    );
  });
  test.afterAll(async () => {
    await testQuery("DELETE FROM user_type_permissions WHERE id = 'ut-admin-audit-void'");
  });
  test.afterEach(cleanup);

  test('logins, till work and readings are written by the server', async ({ request }) => {
    test.setTimeout(240_000);

    const login = (username: string, password: string) =>
      request.post('/api/auth/login', { data: { username, password } });
    expect((await login('test.admin', 'Test@1234')).status()).toBe(200);
    expect((await login('test.admin', 'not-the-password')).status()).toBe(401);
    expect((await login('nobody.here', 'x')).status()).toBe(401);

    const shiftId = (await ok(await request.post('/api/pos/shifts', {
      data: { userId: ADMIN_UID, terminalId: TERMINAL_ID, startingCash: 500 },
    }))).data.shiftId;
    // A repeated start returns the open shift and is not a second event.
    await ok(await request.post('/api/pos/shifts', {
      data: { userId: ADMIN_UID, terminalId: TERMINAL_ID, startingCash: 500 },
    }));
    for (const type of ['deposit', 'pickup']) {
      await ok(await request.post('/api/pos/cash-transfer', {
        data: { shiftId, terminalId: TERMINAL_ID, userId: ADMIN_UID, amount: 100, type, reason: 'float' },
      }));
    }

    const sell = async (quantity: number) =>
      (await ok(await request.post('/api/pos/checkout', {
        data: {
          items: [{ id: PRODUCT_ID, name: 'Audit Soap', price: 112, quantity, discount: 0 }],
          customer: { id: 'walk-in' },
          paymentMethod: 'Cash',
          totalDue: 112 * quantity, subtotal: 112 * quantity,
          userId: ADMIN_UID, shiftId, terminalId: TERMINAL_ID,
          amountTendered: 112 * quantity, change: 0,
          payments: [{ method: 'Cash', amount: 112 * quantity }],
        },
      }))).data;
    const returned = await sell(2);
    const voided = await sell(1);
    const officeVoided = await sell(3);

    const line = { productId: PRODUCT_ID, productName: 'Audit Soap', quantity: 1, price: 112 };
    const till = { saleId: returned.saleId, userId: ADMIN_UID, terminalId: TERMINAL_ID, shiftId };
    await ok(await request.post('/api/sales/returns', { data: { ...till, items: [line] } }));
    await ok(await request.post('/api/sales/exchanges', { data: { ...till, returnItem: line, newItem: line } }));
    await ok(await request.post('/api/pos/void-transaction', {
      data: { saleId: voided.saleId, voidReason: 'Wrong quantity', voidedByUserId: ADMIN_UID },
    }));
    await ok(await request.post(`/api/sales/invoices/${officeVoided.invoiceId}/void`, { data: { uid: ADMIN_UID } }));

    const x = (await (await request.get(`/api/sales/x-reading?shiftId=${shiftId}&limit=1`)).json()).data[0];
    await ok(await request.post('/api/sales/x-reading', {
      data: { ...x, readingNumber: 'X-AUDIT-1', shiftStatus: 'completed', readingData: x },
    }));
    await ok(await request.put('/api/pos/shifts', { data: { shiftId, actualCash: 600, cashDifference: -12 } }));
    await ok(await request.post('/api/sales/z-reading', {
      data: { terminalId: TERMINAL_ID, cashierName: 'Test Admin', userId: ADMIN_UID },
    }));

    // The sale entry is written after the response, so wait for the third.
    await expect.poll(async () => (await logs('SALE')).length).toBe(3);

    const all = await logs();
    const count = (action: string) => all.filter((r) => r.action === action).length;
    for (const [action, expected] of Object.entries({
      LOGIN: 1, LOGIN_FAILED: 2, SHIFT_START: 1, SHIFT_END: 1, CASH_DEPOSIT: 1, CASH_PICKUP: 1,
      SALE: 3, RETURN: 1, EXCHANGE: 1, VOID: 2, X_READING: 1, Z_READING: 1,
    })) {
      expect(count(action), action).toBe(expected);
    }
    for (const row of all) {
      expect(row.source, row.description).toBe('server');
      // Everything but the unknown username is attributed to the real user.
      if (!row.description.includes('nobody.here')) {
        expect(row.user_uid, row.description).toBe(ADMIN_UID);
        expect(row.user_name, row.description).toBe('Test Admin');
      }
    }
    expect(all.find((r) => r.description.includes('nobody.here'))!.user_name).toBe('nobody.here');
    expect(JSON.stringify(all)).not.toContain('not-the-password');

    const voids = await logs('VOID');
    expect(voids.map((r) => r.module).sort()).toEqual(['POS', 'SALES']);
    for (const row of voids) {
      expect(row.changes.status.new).toBe('Voided');
      expect(row.changes.status.old).not.toBe('Voided');
    }
  });

  test('changes keep old and new values, and the log page shows them', async ({ page, request }) => {
    test.setTimeout(240_000);

    await ok(await request.get('/api/pos-settings'));
    const [before]: any[] = await testQuery('SELECT address, void_auth_password FROM pos_settings LIMIT 1');
    try {
      await ok(await request.post('/api/pos-settings', {
        headers: ACTOR, data: { address: 'Audit Street 1', voidAuthPassword: 'audit-secret-9' },
      }));
      // Saving the same values again changes nothing, so records nothing.
      await ok(await request.post('/api/pos-settings', { headers: ACTOR, data: { address: 'Audit Street 1' } }));
    } finally {
      await testQuery('UPDATE pos_settings SET address = ?, void_auth_password = ?',
        [before.address, before.void_auth_password]);
    }
    const settings = await logs('UPDATE');
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ module: 'SETTINGS', user_uid: ADMIN_UID, source: 'server' });
    expect(settings[0].changes.address).toEqual({ old: before.address, new: 'Audit Street 1' });
    expect(settings[0].changes.voidAuthPassword).toEqual({ old: '(hidden)', new: '(hidden)' });
    expect(JSON.stringify(settings)).not.toContain('audit-secret-9');

    const terminal = (await ok(await request.post('/api/pos-terminals', {
      headers: ACTOR, data: { terminalDescription: 'Audit Terminal', min: 'MIN-A', serialNumber: 'SN-A' },
    }))).data;
    await ok(await request.put('/api/pos-terminals', { headers: ACTOR, data: { id: terminal.id, min: 'MIN-B' } }));
    await ok(await request.delete(`/api/pos-terminals?id=${terminal.id}`, { headers: ACTOR }));
    const onTerminal = (await logs()).filter((r) => r.reference_id === terminal.id);
    expect(onTerminal.map((r) => r.action)).toEqual(expect.arrayContaining(['CREATE', 'UPDATE', 'DELETE']));
    expect(onTerminal.find((r) => r.action === 'UPDATE')!.changes).toEqual({ min: { old: 'MIN-A', new: 'MIN-B' } });

    await ok(await request.post('/api/data-management/reset', {
      data: { action: 'clear_purchase_orders', userId: ADMIN_UID },
    }));
    expect(await logs('DATA_RESET')).toMatchObject([{ user_uid: ADMIN_UID, reference_id: 'clear_purchase_orders' }]);

    // A product renamed in the back office: a server action, so the actor comes
    // from the cookie the app layout keeps.
    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/products');
    await page.getByPlaceholder('Search products...').fill('Audit Soap');
    await page.getByRole('row', { name: /Audit Soap/ }).getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('menuitem', { name: 'Edit Product' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Product Name').fill('Audit Soap Renamed');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog).toBeHidden();

    await expect.poll(async () => (await logs()).filter((r) => r.module === 'PRODUCTS' && r.source === 'server').length).toBe(1);
    const [product] = (await logs()).filter((r) => r.module === 'PRODUCTS' && r.source === 'server');
    expect(product).toMatchObject({ user_uid: ADMIN_UID, reference_id: PRODUCT_ID });
    expect(product.changes.name).toEqual({ old: 'Audit Soap', new: 'Audit Soap Renamed' });

    await page.goto('/user-management');
    await page.getByRole('tab', { name: 'Activity Logs' }).click();
    await expect(page.getByText('MIN-A → MIN-B')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Audit Soap → Audit Soap Renamed')).toBeVisible();
  });
});
