import { test, expect, type Page } from '@playwright/test';
import { seedSession, DEFAULT_ADMIN } from './helpers/auth';
import { testQuery, resetPosState } from './helpers/db';
import { TEST_USERS, TEST_TERMINAL } from './fixtures/test-data';
import { version } from '../../package.json';

/**
 * BIR RMO 24-2023 Annex B #10 and #11: the software's name and version on the
 * log-in and home screens, and an online/offline indicator.
 */

const status = (page: Page) => page.getByTestId('connection-status');
const identity = (page: Page) => page.getByTestId('software-version');

test.describe('Software identity and connection status', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  });

  test('the log-in screens show the name, version and Online', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/login');
    await expect(identity(page)).toHaveText(`Vendix v${version}`);
    await expect(status(page)).toHaveText('Online');

    await page.goto('/pos');
    await expect(page.getByRole('heading', { name: 'VENDIX POS' })).toBeVisible();
    // The POS header sits behind the log-in card, so look inside the card.
    const card = page.getByTestId('pos-login-footer');
    await expect(card.getByText(`v${version}`)).toBeVisible();
    await expect(card.getByTestId('connection-status')).toHaveText('Online');
  });

  test('the home screen shows them, and says Offline when the database is unreachable', async ({ page }) => {
    test.setTimeout(180_000);
    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/dashboard');
    await expect(identity(page)).toHaveText(`Vendix v${version}`);
    await expect(status(page)).toHaveText('Online');

    // The server answering that it cannot reach its database.
    await page.route('**/api/system/status', (route) => route.fulfill({ status: 503, json: { online: false } }));
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(status(page)).toHaveText('Offline');
    // And no answer at all.
    await page.unroute('**/api/system/status');
    await page.route('**/api/system/status', (route) => route.abort());
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(status(page)).toHaveText('Offline');
    await page.unroute('**/api/system/status');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(status(page)).toHaveText('Online');
  });

  test('the POS screen shows them', async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript((id) => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
    await page.goto('/pos');
    await page.getByLabel('Username').fill(TEST_USERS.cashier.username);
    await page.getByLabel('Password').fill(TEST_USERS.cashier.password);
    await page.getByRole('button', { name: /login to pos/i }).click();
    await page.getByRole('button', { name: /start shift/i }).click();
    await expect(page.getByRole('heading', { name: /start new shift/i })).toBeHidden();
    await expect(identity(page)).toHaveText(`Vendix v${version}`);
    await expect(status(page)).toHaveText('Online');
  });
});
