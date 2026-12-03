import { test, expect } from '@playwright/test';
import { TEST_USERS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';

/**
 * Usa ka Start Shift, usa ka shift — bisan doble ang Enter o ang request.
 */

const cashier = TEST_USERS.cashier;

const activeShifts = () => testQuery("SELECT id FROM shifts WHERE status = 'active'");

test.describe('POS start shift', () => {
  test.beforeEach(async () => {
    await resetPosState();
    // Sirado by default ang POS sa browser.
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  });

  test('dungan nga request → usa ra ka active shift, parehas nga id', async ({ request }) => {
    const start = () => request.post('/api/pos/shifts', {
      data: { userId: cashier.uid, terminalId: TEST_TERMINAL.id, startingCash: 100 },
    });
    const responses = await Promise.all([start(), start(), start(), start()]);
    const bodies = await Promise.all(responses.map(r => r.json()));

    expect(bodies.map(b => b.success)).toEqual([true, true, true, true]);
    expect(new Set(bodies.map(b => b.data.shiftId)).size).toBe(1);
    expect(await activeShifts()).toHaveLength(1);
  });

  test('Enter makatulo samtang hinay ang server → usa ra ka request', async ({ page }) => {
    let posts = 0;
    await page.route('**/api/pos/shifts', async route => {
      if (route.request().method() === 'POST') {
        posts++;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      await route.continue();
    });
    await page.addInitScript(id => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
    await page.goto('/pos');
    await page.getByLabel('Username').fill(cashier.username);
    await page.getByLabel('Password').fill(cashier.password);
    await page.getByRole('button', { name: /login to pos/i }).click();

    const dialog = page.getByRole('heading', { name: /start new shift/i });
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();

    expect(posts).toBe(1);
    expect(await activeShifts()).toHaveLength(1);
  });
});
