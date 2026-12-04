import { test, expect } from '@playwright/test';
import { seedSession, DEFAULT_ADMIN } from './helpers/auth';
import { testQuery } from './helpers/db';

/** POS Setup > General: the large invoice's "Show Terminal" switch is saved. */
test.describe('Large invoice options', () => {
  test('switching Show Terminal off and on is saved', async ({ page, request }) => {
    test.setTimeout(180_000);
    // The first read adds any settings column the database does not have yet.
    expect((await request.get('/api/pos-settings')).ok()).toBeTruthy();
    await testQuery('UPDATE pos_settings SET enable_large_invoice = 1, large_invoice_show_terminal = 1');

    const saved = async () =>
      Number((await testQuery('SELECT large_invoice_show_terminal AS v FROM pos_settings LIMIT 1'))[0].v);

    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/settings/pos-setup');
    await page.getByRole('tab', { name: /^general$/i }).click();
    const toggle = page.getByRole('switch', { name: 'Show Terminal' });
    await expect(toggle).toBeChecked({ timeout: 30_000 });

    for (const expected of [0, 1]) {
      await toggle.click();
      await page.getByRole('button', { name: /save settings/i }).click();
      await expect.poll(saved, { timeout: 30_000 }).toBe(expected);
    }

    await page.reload();
    await page.getByRole('tab', { name: /^general$/i }).click();
    await expect(toggle).toBeChecked({ timeout: 30_000 });
    await testQuery('UPDATE pos_settings SET enable_large_invoice = 0');
  });
});
