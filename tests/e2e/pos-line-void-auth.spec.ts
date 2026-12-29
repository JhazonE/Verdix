import { test, expect, type Page } from '@playwright/test';
import { TEST_USERS, TEST_PRODUCTS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';

/**
 * Line Void Authentication: ang auth mauna, dayon pa ang pagpili kung
 * selected item ba o tanan ang i-void.
 */

const cashier = TEST_USERS.cashier;
const product = TEST_PRODUCTS[0];

const barcodeInput = (page: Page) => page.getByPlaceholder(/scan barcode or enter product sku/i);
const cartLine = (page: Page) => page.locator('[id^="pos-item-"]');
const authDialog = (page: Page) => page.getByText('Please provide credentials to Void Line Items');
const choiceDialog = (page: Page) => page.getByRole('alertdialog', { name: 'Void Line' });

async function openCartWithOneItem(page: Page) {
  // Walay IP match ang test browser, mao nga i-pili daan ang terminal.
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
    await expect(cartLine(page).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.locator('td .rounded-full').first().click();
}

async function setLineVoidAuth(enabled: boolean) {
  await testQuery(
    `UPDATE pos_settings SET enable_line_void_auth = ?, line_void_auth_username = 'voidauth', line_void_auth_password = 'secret123'`,
    [enabled ? 1 : 0],
  );
}

async function authenticate(page: Page, password: string) {
  await page.getByLabel('Username').fill('voidauth');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Authenticate' }).click();
}

test.describe('POS Line Void Authentication', () => {
  test.beforeEach(async () => {
    await resetPosState();
    // Sirado by default ang POS sa browser.
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  });

  test.afterAll(async () => {
    await setLineVoidAuth(false);
  });

  for (const button of ['Void Selected Item', 'Void All Items']) {
    test(`enabled → auth una, dayon "${button}" nga wala nay ikaduhang auth`, async ({ page }) => {
      await setLineVoidAuth(true);
      await openCartWithOneItem(page);

      await page.keyboard.press('F2');
      await expect(authDialog(page)).toBeVisible();
      await expect(choiceDialog(page)).toBeHidden();

      await authenticate(page, 'secret123');
      await expect(choiceDialog(page)).toBeVisible();
      await expect(authDialog(page)).toBeHidden();
      await expect(cartLine(page)).toHaveCount(1);

      await page.getByRole('button', { name: button }).click();
      await expect(cartLine(page)).toHaveCount(0);
      await expect(authDialog(page)).toBeHidden();

      // Magamit gihapon ang POS human masira ang duha ka dialog.
      await barcodeInput(page).click();
    });
  }

  test('enabled → sayop nga password, dili mogawas ang pagpilian', async ({ page }) => {
    await setLineVoidAuth(true);
    await openCartWithOneItem(page);

    await page.keyboard.press('F2');
    await authenticate(page, 'wrongpass');
    await expect(page.getByText('Invalid credentials')).toBeVisible();
    await expect(choiceDialog(page)).toBeHidden();
    await expect(cartLine(page)).toHaveCount(1);
  });

  test('disabled → diretso sa pagpilian, walay auth', async ({ page }) => {
    await setLineVoidAuth(false);
    await openCartWithOneItem(page);

    await page.keyboard.press('F2');
    await expect(choiceDialog(page)).toBeVisible();
    await expect(authDialog(page)).toBeHidden();
    await page.getByRole('button', { name: 'Void Selected Item' }).click();
    await expect(cartLine(page)).toHaveCount(0);
  });
});
