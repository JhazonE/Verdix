import { test, expect } from '@playwright/test';
import { seedSession } from './helpers/auth';
import { testQuery, resetPosState } from './helpers/db';

// Sales by Product → expand a product → Transaction History shows the SI
// number only, under "SI No.", never "OR # / SI No." with the per-terminal
// order counter beside it.

const TERMINAL_ID = 'test-terminal-1';
const ADMIN_UID = 'test-admin-uid';
const PRODUCT_ID = 'SEEDED-SI-ONLY-PRODUCT';
const SHIFT_ID = 'shift-si-only';

async function cleanup() {
  await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [PRODUCT_ID]);
  await testQuery('DELETE FROM products WHERE id = ?', [PRODUCT_ID]);
}

test.describe('Sales by Product', () => {
  test.beforeEach(async () => {
    await resetPosState();
    await cleanup();
    await testQuery(
      `INSERT INTO products (id, name, price, cost, stock, sku, availability, type)
       VALUES (?, 'SI Only Foil', 100, 60, 50, 'SKU-SI-ONLY', 'Available', 'standard')`,
      [PRODUCT_ID],
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, factor, cost, price, is_base)
       VALUES ('psu-base-si-only', ?, 'Piece', 1, 60, 100, 1)`,
      [PRODUCT_ID],
    );
    await testQuery(
      `INSERT INTO shifts (id, user_id, terminal_id, status, start_time, starting_cash)
       VALUES (?, ?, ?, 'active', NOW(), 0)`,
      [SHIFT_ID, ADMIN_UID, TERMINAL_ID],
    );
  });

  test.afterEach(cleanup);

  test('transaction detail shows SI No. only', async ({ page, request }) => {
    test.setTimeout(240_000);

    const res = await request.post('/api/pos/checkout', {
      data: {
        items: [{ id: PRODUCT_ID, name: 'SI Only Foil', price: 100, quantity: 1, discount: 0 }],
        customer: { id: 'walk-in' },
        paymentMethod: 'Cash',
        totalDue: 100, subtotal: 100,
        userId: ADMIN_UID, shiftId: SHIFT_ID, terminalId: TERMINAL_ID,
        amountTendered: 100, change: 0,
        payments: [{ method: 'Cash', amount: 100 }],
      },
    });
    const body = await res.json();
    expect(body.error, 'checkout failed').toBeUndefined();
    const { siNumber, orderNumber } = body.data;
    expect(siNumber, 'sale took an SI number').toBeTruthy();
    expect(body.data.birOrNumber ?? null, 'no OR number is issued').toBeNull();

    await seedSession(page);
    await page.goto('/sales/by-product');

    const row = page.locator('table tbody tr', { hasText: 'SI Only Foil' }).first();
    await expect(row).toBeVisible({ timeout: 90_000 });
    await row.locator('button').first().click();

    await expect(page.getByRole('columnheader', { name: 'SI No.', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('OR # / SI No.')).toHaveCount(0);

    const detail = page.locator('table table tbody tr').first();
    await expect(detail).toContainText(String(siNumber).padStart(6, '0'));
    // The order counter must not sit beside the SI (it differs from the SI here).
    if (String(orderNumber) !== String(siNumber)) {
      await expect(detail).not.toContainText(`${orderNumber} /`);
    }
    await page.screenshot({ path: 'test-results/by-product-si-only.png' });
  });
});
