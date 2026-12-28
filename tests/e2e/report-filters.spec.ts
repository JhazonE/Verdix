import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { seedSession } from './helpers/auth';
import { testQuery, resetPosState } from './helpers/db';

// Expanded rows and exports must use the same filters as the report above them.

const PRODUCT_ID = 'SEEDED-FILTERS-PRODUCT';
const NAME = 'Filter Foil';
const INVOICE_ID = 'inv-filters-test';

async function cleanup() {
  await testQuery('DELETE FROM sales_invoice_items WHERE sales_invoice_id = ?', [INVOICE_ID]);
  await testQuery('DELETE FROM sales_invoices WHERE id = ?', [INVOICE_ID]);
  await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM products WHERE id = ?', [PRODUCT_ID]);
}

async function exportText(page: Page, item: string) {
  await page.getByRole('button', { name: 'Export' }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: item }).click();
  return fs.readFileSync(await (await downloading).path(), 'utf8');
}

test.describe('Report filters reach details and exports', () => {
  test.beforeEach(async ({ page, request }) => {
    test.setTimeout(90_000);
    await resetPosState();
    await cleanup();
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, ?, 100, 60, 50, 'SKU-FILTERS', 'Available', 'standard')`, [PRODUCT_ID, NAME]);
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-filters', ?, 'Piece', 1, 60, 100, 1)`, [PRODUCT_ID]);
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES ('shift-filters', 'test-admin-uid', 'test-terminal-1', 'active', NOW(), 0)`);
    // A till sale of 100 today, and a back-office invoice of 200 on the 1st.
    const res = await request.post('/api/pos/checkout', {
      data: {
        items: [{ id: PRODUCT_ID, name: NAME, price: 100, quantity: 1, discount: 0 }],
        customer: { id: 'walk-in' }, paymentMethod: 'Cash', totalDue: 100, subtotal: 100,
        userId: 'test-admin-uid', shiftId: 'shift-filters', terminalId: 'test-terminal-1',
        amountTendered: 100, change: 0, payments: [{ method: 'Cash', amount: 100 }],
      },
    });
    expect((await res.json()).error, 'checkout failed').toBeUndefined();
    await testQuery(
      `INSERT INTO sales_invoices (id, reference, invoice_date, due_date, total, status, transaction_source)
       VALUES (?, 'INV-FILTERS', DATE_FORMAT(CURDATE(), '%Y-%m-01'), CURDATE(), 200, 'Pending', 'Backoffice')`,
      [INVOICE_ID]);
    await testQuery(
      `INSERT INTO sales_invoice_items (id, sales_invoice_id, product_id, product_name, quantity, price)
       VALUES ('sii-filters', ?, ?, ?, 2, 100)`, [INVOICE_ID, PRODUCT_ID, NAME]);
    await seedSession(page);
  });

  test.afterEach(cleanup);

  test('Sales by Date: a month row lists the whole month; export follows Source', async ({ page }) => {
    await page.goto('/sales/by-date');
    await expect(page.locator('table tbody tr').first()).toContainText('₱', { timeout: 45_000 });
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByRole('menuitem', { name: /Time Interval/ }).press('ArrowRight');
    await page.getByRole('menuitemradio', { name: 'Monthly' }).click();

    const row = page.locator('table tbody tr').first();
    await expect(row).toContainText('300.00');
    await row.locator('button').first().click(); // the arrow itself
    const lines = page.locator('table table tbody tr');
    await expect(lines).toHaveCount(2, { timeout: 30_000 });

    await page.getByRole('button', { name: 'POS', exact: true }).click();
    await expect(lines).toHaveCount(1);
    await expect(row).toContainText('100.00');
    const csv = await exportText(page, 'Export to CSV');
    expect(csv).toContain('"100"');
    expect(csv).not.toContain('"300"');
  });

  test('Sales by Product/Service: open rows follow Source', async ({ page }) => {
    await page.goto('/sales/by-product');
    const row = page.locator('table tbody tr', { hasText: NAME }).first();
    await expect(row).toBeVisible({ timeout: 45_000 });
    await row.locator('button').first().click();
    const lines = page.locator('table table tbody tr');
    await expect(lines).toHaveCount(2, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Backoffice', exact: true }).click();
    await expect(lines).toHaveCount(1);
    await expect(lines).toContainText('FILTERS');
  });

  test('POS Sales Detail: export follows the search', async ({ page }) => {
    await page.goto('/sales/details');
    await expect(page.locator('table tbody')).toContainText('FILTERS', { timeout: 45_000 });
    await page.getByPlaceholder('Search SI No., customer...').fill('INV-FILTERS');
    await expect(page.locator('table tbody')).not.toContainText('000001');
    await page.waitForTimeout(1000);
    const csv = await exportText(page, 'Export CSV');
    expect(csv.trim().split('\n'), 'header and the one matching line').toHaveLength(2);
    expect(csv).toContain('FILTERS');
  });

  test('Sales Analysis and Product Velocity load with their filters', async ({ page }) => {
    const hourly = page.waitForRequest((r) => r.url().includes('/sales/by-date') && r.url().includes('interval=hourly'));
    await page.goto('/sales/analysis');
    await hourly;
    await expect(page.getByText('Hourly Sales Analysis')).toBeVisible({ timeout: 45_000 });

    await page.goto('/reports/velocity');
    await expect(page.locator('table tbody')).toContainText(NAME, { timeout: 45_000 });
    await page.getByPlaceholder('Search product, barcode...').fill('zzz-no-such');
    await expect(page.locator('table tbody')).toContainText('No data available.');
    await page.getByPlaceholder('Search product, barcode...').fill('filter f');
    await expect(page.locator('table tbody tr')).toHaveCount(1);
    await expect(page.locator('table tbody')).toContainText(NAME);
  });
});
