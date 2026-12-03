import { test, expect, type Page } from '@playwright/test';
import { TEST_USERS, TEST_PRODUCTS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';

/**
 * Pag-refresh sa POS: ang na-punch dili mawala, ug ang nabayran na dili mobalik.
 */

const cashier = TEST_USERS.cashier;
const product = TEST_PRODUCTS[0];

async function loginAndStartShift(page: Page) {
  // Walay IP match ang test browser, mao nga i-pili daan ang terminal.
  await page.addInitScript(id => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  await page.goto('/pos');
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
  await page.getByRole('button', { name: /start shift/i }).click();
  // Ang barcode input makita na bisan abli pa ang dialog, mao nga hulaton kini.
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeHidden();
  await expect(barcodeInput(page)).toBeVisible();
}

const barcodeInput = (page: Page) => page.getByPlaceholder(/scan barcode or enter product sku/i);
const cartLine = (page: Page) => page.locator('[id^="pos-item-"]');

async function punch(page: Page) {
  await expect(async () => {
    await barcodeInput(page).fill(product.barcode);
    await barcodeInput(page).press('Enter');
    await expect(cartLine(page).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
}

test.describe('POS refresh', () => {
  test.beforeEach(async () => {
    await resetPosState();
    // Sirado by default ang POS sa browser.
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  });

  test('ang na-punch naa gihapon human sa refresh, bisan kaduha', async ({ page }) => {
    await loginAndStartShift(page);
    await punch(page);

    for (let i = 0; i < 2; i++) {
      await page.reload();
      await expect(cartLine(page)).toHaveCount(1);
      await expect(cartLine(page).first()).toContainText(product.name);
    }
  });

  test('ang nabayran na dili mobalik bisan gi-refresh sa receipt prompt', async ({ page }) => {
    await loginAndStartShift(page);
    await punch(page);

    await barcodeInput(page).click();
    await barcodeInput(page).press('Enter');
    await expect(page.getByText(/tender payment/i)).toBeVisible();
    await page.getByRole('button', { name: /confirm payment/i }).click();
    await expect(page.getByText(/saved successfully/i)).toBeVisible();

    // Wala pa gi-close ang receipt prompt.
    await page.reload();
    await expect(page.getByText(/cart is empty/i)).toBeVisible();
    await expect(cartLine(page)).toHaveCount(0);
  });

  test('End Shift mopapas sa gi-save nga cart', async ({ page }) => {
    await loginAndStartShift(page);
    await punch(page);

    await page.keyboard.press('Control+1');
    await page.getByRole('button', { name: /confirm and end shift/i }).click();
    await expect(page.getByText(/shift closed and x-reading saved/i).first()).toBeVisible();

    expect(await page.evaluate(() => localStorage.getItem('pos_current_cart'))).toBeNull();

    // Sunod nga login: limpyo ang cart.
    await page.reload();
    await loginAndStartShift(page);
    await expect(page.getByText(/cart is empty/i)).toBeVisible();
    await expect(cartLine(page)).toHaveCount(0);
  });
});
