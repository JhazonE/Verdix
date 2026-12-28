import { test, expect, type Page } from '@playwright/test';
import { TEST_USERS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';
import { seedSession } from './helpers/auth';

/**
 * POS Setup → General → Cash Count & Readings: ang Show Shift Settlement ug
 * ang Save Readings Only.
 */

const cashier = TEST_USERS.cashier;

const count = async (table: 'x_readings' | 'z_readings') =>
  Number(((await testQuery(`SELECT COUNT(*) AS n FROM ${table} WHERE terminal_id = ?`, [TEST_TERMINAL.id])) as any[])[0].n);

const unlockTerminal = () =>
  testQuery('UPDATE pos_terminals SET business_date_locked_at = NULL WHERE id = ?', [TEST_TERMINAL.id]);

async function openCashCount(page: Page) {
  await page.addInitScript(id => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  await page.goto('/pos');
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
  await page.getByRole('button', { name: /start shift/i }).click();
  await page.getByRole('button', { name: /cash count/i }).click();
  await expect(page.getByRole('heading', { name: 'End Current Shift' })).toBeVisible();
}

test.describe('POS cash count and reading toggles', () => {
  // Ang unang /pos sa dev server mag-compile pa.
  test.describe.configure({ timeout: 90_000 });

  test.beforeEach(async ({ request }) => {
    await request.get('/api/pos-settings'); // adds any missing column
    await resetPosState();
    await unlockTerminal();
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1, enable_shift_settlement = 1, reading_save_only = 0');
  });

  test.afterAll(async () => {
    await unlockTerminal();
    await testQuery('UPDATE pos_settings SET enable_shift_settlement = 1, reading_save_only = 0');
  });

  test('defaults: settlement shows, and X-Reading opens a preview', async ({ page }) => {
    await openCashCount(page);
    await expect(page.getByRole('heading', { name: 'Shift Settlement' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Exact Amount' })).toBeVisible();

    await page.getByRole('button', { name: 'Confirm and End Shift' }).click();
    await page.getByRole('button', { name: 'X-Reading', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'X-READING REPORT' })).toBeVisible();
  });

  test('settlement off: only denominations show, and the variance is still recorded', async ({ page }) => {
    await testQuery('UPDATE pos_settings SET enable_shift_settlement = 0');
    // Bisan Exact Amount ang nahinumdoman sa terminal.
    await page.addInitScript(() => localStorage.setItem('pos_end_shift_mode', 'exact'));
    await openCashCount(page);

    await expect(page.getByText('₱1,000', { exact: true })).toBeVisible();
    for (const text of ['Shift Settlement', 'Expected Transfer', 'Cash Shortage', 'Exact Amount']) {
      await expect(page.getByText(text)).toHaveCount(0);
    }

    await page.getByRole('dialog').locator('input').first().fill('2');
    await page.getByRole('button', { name: 'Confirm and End Shift' }).click();
    await expect(page.getByText('Shift Ended Successfully')).toBeVisible();

    const [shift] = (await testQuery("SELECT * FROM shifts WHERE status <> 'active' ORDER BY start_time DESC LIMIT 1")) as any[];
    expect(Number(shift.actual_cash)).toBe(2000);
    expect(Number(shift.cash_difference)).toBe(2000 - Number(shift.starting_cash));
  });

  test('save only: X, Overall and Z are saved with no preview and no duplicate', async ({ page }) => {
    await testQuery('UPDATE pos_settings SET reading_save_only = 1');
    const [x, z] = [await count('x_readings'), await count('z_readings')];
    await openCashCount(page);
    await page.getByRole('button', { name: 'Confirm and End Shift' }).click();

    await page.getByRole('button', { name: 'X-Reading', exact: true }).click();
    await expect(page.getByText('X-Reading Saved', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'X-READING REPORT' })).toHaveCount(0);
    expect(await count('x_readings')).toBe(x + 1);

    await page.getByRole('button', { name: 'Overall', exact: true }).click();
    await expect(page.getByText('Overall Reading Saved', { exact: true })).toBeVisible();
    await expect(page.getByText('OVERALL TERMINAL READING')).toHaveCount(0);

    await page.getByRole('button', { name: 'Z-Reading', exact: true }).click();
    await expect(page.getByText(/saved without a preview or print/)).toBeVisible();
    expect(await count('z_readings')).toBe(z);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Z-Reading Saved', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /finalize/i })).toHaveCount(0);
    expect(await count('z_readings')).toBe(z + 1);
  });

  test('both switches save from POS Setup', async ({ page }) => {
    await seedSession(page);
    await page.goto('/settings/pos-setup');
    await page.getByRole('tab', { name: /general/i }).click();
    await page.getByRole('switch', { name: 'Show Shift Settlement' }).click();
    await page.getByRole('switch', { name: 'Save Readings Only' }).click();
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect.poll(async () => {
      const [row] = (await testQuery('SELECT enable_shift_settlement AS a, reading_save_only AS b FROM pos_settings')) as any[];
      return [Number(row.a), Number(row.b)];
    }).toEqual([0, 1]);
  });
});
