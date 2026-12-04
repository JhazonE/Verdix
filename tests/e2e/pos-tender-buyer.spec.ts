import { test, expect, type Page } from '@playwright/test';
import { TEST_USERS, TEST_PRODUCTS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';

/**
 * Tender screen: the optional invoice buyer fields can be typed with the real
 * keyboard and are filed with the sale.
 */

const cashier = TEST_USERS.cashier;
const product = TEST_PRODUCTS[0];

const barcodeInput = (page: Page) => page.getByPlaceholder(/scan barcode or enter product sku/i);

async function openTender(page: Page) {
  await page.addInitScript(id => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  await page.goto('/pos');
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
  await page.getByRole('button', { name: /start shift/i }).click();
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeHidden();
  await expect(async () => {
    await barcodeInput(page).fill(product.barcode);
    await barcodeInput(page).press('Enter');
    await expect(page.locator('[id^="pos-item-"]').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await barcodeInput(page).click();
  await barcodeInput(page).press('Enter');
  await expect(page.getByText(/tender payment/i)).toBeVisible();
}

test.describe('POS tender: invoice buyer', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  });

  test('buyer details typed for a walk-in are filed with the sale', async ({ page }) => {
    await openTender(page);

    await page.getByRole('button', { name: /invoice buyer/i }).click();
    const typed = {
      'Sold To': 'Juan Dela Cruz Trading',
      Address: '12 Rizal St., Brgy. 5',
      TIN: '123-456-789-000',
      'Business Style': 'Sari-sari Store',
    };
    for (const [label, value] of Object.entries(typed)) {
      const field = page.getByLabel(label, { exact: true });
      await field.click();
      await field.pressSequentially(value);
      await expect(field).toHaveValue(value);
    }

    await page.getByRole('button', { name: /confirm payment/i }).click();
    await expect(page.getByText(/saved successfully/i)).toBeVisible();

    const rows = await testQuery(
      'SELECT buyer_name, buyer_address, buyer_tin, buyer_business_style FROM sales_transactions WHERE buyer_tin = ?',
      [typed.TIN],
    ) as any[];
    expect(rows.map(r => ({ ...r }))).toEqual([{
      buyer_name: typed['Sold To'],
      buyer_address: typed.Address,
      buyer_tin: typed.TIN,
      buyer_business_style: typed['Business Style'],
    }]);
  });
});
