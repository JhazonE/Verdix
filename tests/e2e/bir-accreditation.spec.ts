import { test, expect } from '@playwright/test';
import { testQuery, resetPosState } from './helpers/db';
import { seedSession } from './helpers/auth';
import { TEST_USERS, TEST_TERMINAL, TEST_PASSWORD } from './fixtures/test-data';

/**
 * BIR accreditation items: the software supplier footer settings, the Reset
 * Counter, and the standalone /pos/z-reading page.
 */

const admin = TEST_USERS.admin;
const terminal = TEST_TERMINAL.id;

const resetCounter = async () =>
  Number((await testQuery('SELECT reset_counter AS c FROM pos_terminals WHERE id = ?', [terminal]))[0].c);

test.describe('BIR accreditation', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await testQuery('DELETE FROM z_readings');
    await testQuery('UPDATE pos_terminals SET business_date_locked_at = NULL');
  });

  test('the supplier accreditation fields are saved and read back', async ({ page, request }) => {
    // GET first: it adds the columns on an install that has not migrated.
    await request.get('/api/pos-settings');
    await seedSession(page);
    await page.goto('/settings/pos-setup');
    await page.getByRole('tab', { name: 'BIR' }).click();
    const typed = {
      'Supplier Name': 'Sample Soft Corp',
      'Supplier Address': '45 Osmena Blvd',
      'Supplier TIN': '111-222-333-000',
      'Accreditation No.': 'ACC-777',
    };
    for (const [label, value] of Object.entries(typed)) {
      await page.getByLabel(label, { exact: true }).fill(value);
    }
    await page.getByLabel('Date Issued', { exact: true }).fill('2026-01-15');
    await page.getByRole('button', { name: /save settings/i }).click();
    await expect(page.getByText('Settings Saved', { exact: true }).first()).toBeVisible();

    const { data } = await (await request.get('/api/pos-settings')).json();
    expect([
      data.supplierName, data.supplierAddress, data.supplierTin,
      data.supplierAccreditationNo, data.supplierAccreditationDate,
    ]).toEqual(['Sample Soft Corp', '45 Osmena Blvd', '111-222-333-000', 'ACC-777', '2026-01-15']);

    const overall = await (await request.get(`/api/sales/overall-reading?terminalId=${terminal}`)).json();
    expect(overall.data.businessSettings.supplierName).toBe('Sample Soft Corp');

    await testQuery(`UPDATE pos_settings SET supplier_name = NULL, supplier_address = NULL, supplier_tin = NULL,
      supplier_accreditation_no = NULL, supplier_accreditation_date = NULL`);
  });

  test('clearing sales resets the accumulated total and counts it, once', async ({ request }) => {
    await testQuery('UPDATE pos_terminals SET reset_counter = 2 WHERE id = ?', [terminal]);
    await testQuery(
      'INSERT INTO z_readings (reading_number, report_date, terminal_id, net_sales) VALUES (?, NOW(), ?, 500)',
      ['RC-1', terminal],
    );

    const clear = () => request.post('/api/data-management/reset', { data: { action: 'clear_sales' } });
    expect((await clear()).status()).toBe(200);
    expect(await resetCounter()).toBe(3);

    const z = await (await request.get(`/api/sales/z-reading?mode=current&terminalId=${terminal}`)).json();
    expect([z.data[0].resetCounter, z.data[0].previousReading]).toEqual([3, 0]);

    // Nothing accumulated since: nothing to reset, nothing counted.
    expect((await clear()).status()).toBe(200);
    expect(await resetCounter()).toBe(3);

    // The BIR sales summary reports the counters.
    await testQuery(
      `INSERT INTO z_readings (reading_number, report_date, terminal_id, z_counter, reset_counter)
       VALUES ('RC-2', NOW(), ?, 7, 3)`,
      [terminal],
    );
    await testQuery(
      `INSERT INTO sales_transactions (id, total, status) VALUES ('rc-sale', 112, 'Paid')`,
    );
    await testQuery(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price)
       VALUES ('rc-sale-item', 'rc-sale', 'test-prod-1', 'Test Coffee', 1, 112)`,
    );
    await testQuery(
      `INSERT INTO pos_transactions (id, sale_id, terminal_id, user_id, subtotal, total_amount, transaction_type, transaction_time, is_training)
       VALUES ('rc-pt', 'rc-sale', ?, ?, 112, 112, 'sale', NOW(), 0)`,
      [terminal, admin.uid],
    );
    const [{ today }]: any[] = await testQuery("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today");
    await testQuery(
      `INSERT INTO pos_transaction_items (id, pos_transaction_id, sale_item_id, product_id, product_name, quantity, unit_price, line_total)
       VALUES ('rc-item', 'rc-pt', 'rc-sale-item', 'test-prod-1', 'Test Coffee', 1, 112, 112)`,
    );
    const bir = await (await request.get(`/api/sales/bir-summary?startDate=${today}&endDate=${today}`)).json();
    expect([bir.data.dailySummary[0].resetCounter, bir.data.dailySummary[0].zCounter]).toEqual([3, 7]);
  });

  test('/pos/z-reading files the reading under this machine\'s terminal', async ({ page }) => {
    test.setTimeout(240_000);
    await seedSession(page);
    await page.addInitScript(id => localStorage.setItem('pos_terminal_id', id), terminal);
    await page.goto('/pos/z-reading');

    await page.getByLabel('Username').fill(admin.username);
    await page.getByLabel('Password').fill(TEST_PASSWORD);
    await page.getByRole('button', { name: /^authenticate$/i }).click();

    await page.getByRole('button', { name: /^finalize$/i }).click();
    await page.getByRole('button', { name: /no, save only/i }).click();
    await expect(page.getByText('Z-Reading Saved', { exact: true }).first()).toBeVisible();

    const rows: any[] = await testQuery('SELECT terminal_id FROM z_readings');
    expect(rows.map(r => r.terminal_id)).toEqual([terminal]);

    await testQuery('UPDATE pos_terminals SET business_date_locked_at = NULL');
  });
});
