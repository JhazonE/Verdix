import { test, expect } from '@playwright/test';
import { seedSession } from './helpers/auth';

/** Settings > Next Reference Numbers must show the number a new transaction really gets. */
test.describe('Next reference numbers', () => {
  test('the PO form uses the number set in Settings', async ({ page, request }) => {
    test.setTimeout(180_000);
    await seedSession(page);

    await page.goto('/settings/pos-setup');
    const dialog = page.getByRole('dialog');
    await page.getByRole('tab', { name: 'Data' }).click({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Manage', exact: true }).first().click();
    await expect(dialog.getByRole('heading', { name: 'Next Reference Numbers' })).toBeVisible();

    await expect(dialog.getByLabel('Sales Invoice')).toHaveValue(/^INV-\d{6,}$/);
    await expect(dialog.getByLabel('Customer Payment')).toHaveValue(/^\d{6,}$/);
    await expect(dialog.getByLabel('Customer Payment')).not.toBeEditable();
    await expect(dialog.getByLabel('Sales Hold')).toHaveValue('');

    const po = dialog.getByLabel('Purchase Order');
    const current = Number((await po.inputValue()).replace('PO-', ''));
    const wanted = `PO-${String(current + 50).padStart(6, '0')}`;
    await po.fill(wanted);
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog).toBeHidden();

    await page.goto('/purchases/new');
    await expect(page.locator('input[name="reference"]')).toHaveValue(wanted, { timeout: 90_000 });

    const invalid = await request.post('/api/transaction-references', { data: { salesInvoice: 'nope' } });
    expect(invalid.status()).toBe(400);
  });
});
