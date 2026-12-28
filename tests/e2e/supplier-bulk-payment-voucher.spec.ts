import { test, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { seedSession } from './helpers/auth';
import { TEST_PAYMENT_METHOD, TEST_WAREHOUSE, PO_PRODUCT } from './fixtures/test-data';

/** A new supplier owing `total` on one PO. */
async function supplierWithDebt(request: APIRequestContext, name: string, total: number) {
  const id = `sup-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  expect((await request.post('/api/suppliers', { data: { id, name } })).ok()).toBeTruthy();
  const poRef = `PO-${id}`;
  const po = await request.post('/api/purchase-orders', {
    data: {
      supplierId: id, supplierName: name, date: new Date().toISOString(), reference: poRef,
      purchaseType: 'Order', status: 'Pending', paymentMethod: TEST_PAYMENT_METHOD.name,
      receiveToWarehouse: TEST_WAREHOUSE.id,
      items: [{ productId: PO_PRODUCT.id, productName: PO_PRODUCT.name, quantity: 1, cost: total, discount: 0, discountType: 'amount' }],
    },
  });
  expect(po.ok()).toBeTruthy();
  return { id, name, poRef };
}

async function openBulk(page: Page, names: string[]) {
  await page.goto('/suppliers/balance');
  for (const name of names) await page.getByLabel(`Select ${name}`, { exact: true }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: `Pay Selected (${names.length})` }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: TEST_PAYMENT_METHOD.name, exact: true }).click();
  return dialog;
}

const historyRow = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  await seedSession(page);
});

test('bulk payment records one numbered payment per supplier', async ({ page, request }) => {
  const a = await supplierWithDebt(request, `Bulk A ${Date.now()}`, 300);
  const b = await supplierWithDebt(request, `Bulk B ${Date.now()}`, 500);

  const dialog = await openBulk(page, [a.name, b.name]);
  await dialog.getByPlaceholder('Check no., batch ref...').fill('BATCH-9');
  await dialog.getByRole('spinbutton').first().fill('120');
  await dialog.getByRole('button', { name: 'Pay 2 Suppliers' }).click();
  await expect(page.getByText('Bulk Payment Complete', { exact: true }).first()).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.goto('/suppliers/payment');
  const numbers: string[] = [];
  for (const { name } of [a, b]) {
    const row = historyRow(page, name);
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    await expect(row).toContainText('BATCH-9');
    numbers.push((await row.innerText()).match(/SP-\d{6}/)![0]);
  }
  expect(new Set(numbers).size).toBe(2);
  const text = (await historyRow(page, a.name).innerText()) + (await historyRow(page, b.name).innerText());
  expect(text).toContain('120.00');
});

test('bulk payment shows which supplier failed and keeps the others', async ({ page, request }) => {
  const ok = await supplierWithDebt(request, `Bulk OK ${Date.now()}`, 200);
  const bad = await supplierWithDebt(request, `Bulk Gone ${Date.now()}`, 200);

  const dialog = await openBulk(page, [ok.name, bad.name]);
  // Deleted elsewhere while the dialog is open, so its payment cannot be saved.
  expect((await request.delete(`/api/suppliers/${bad.id}`)).ok()).toBeTruthy();
  await dialog.getByRole('button', { name: 'Pay 2 Suppliers' }).click();

  await expect(page.getByText('Some payments failed', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('1 succeeded, 1 failed. Review errors below.').first()).toBeVisible();
  await page.waitForTimeout(2000); // a background refresh must not wipe the result
  await expect(dialog.getByText('Failed', { exact: true })).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: /^Pay \d/ })).toBeDisabled();

  await page.goto('/suppliers/payment');
  await expect(historyRow(page, ok.name)).toHaveCount(1, { timeout: 60_000 });
  await expect(historyRow(page, bad.name)).toHaveCount(0);
});

test('the voucher prints the payment number, reference and PO', async ({ page, request, context }) => {
  await context.addInitScript(() => {
    window.print = () => { (window as any).__printed = true; };
  });
  const s = await supplierWithDebt(request, `Ñ & <Sons> ${Date.now()}`, 1500);

  await page.goto('/suppliers/balance');
  await historyRow(page, s.name).getByRole('button', { name: 'Open menu' }).click({ timeout: 60_000 });
  await page.getByRole('menuitem', { name: 'Make Payment' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount', { exact: true }).fill('1250.5');
  await dialog.getByLabel('Payment Method').click();
  await page.getByRole('option', { name: TEST_PAYMENT_METHOD.name, exact: true }).click();
  await dialog.getByLabel('Reference (Optional)').fill('CHK <77>');
  await dialog.getByLabel('Notes (Optional)').fill('Net < gross');
  await expect(dialog.getByText(s.poRef)).toBeVisible();
  await dialog.getByRole('button', { name: 'Auto-Allocate' }).click();
  await dialog.getByRole('button', { name: 'Record Payment' }).click();

  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Print Voucher' }).click({ timeout: 20_000 });
  const voucher = await popup;
  await expect(voucher.getByText(/^No: SP-\d{6}$/)).toBeVisible();
  const body = voucher.locator('body');
  for (const text of [s.name, 'CHK <77>', 'Net < gross', s.poRef, '₱1,250.50']) await expect(body).toContainText(text);
  await expect.poll(() => voucher.evaluate(() => (window as any).__printed)).toBe(true);
});

test('bulk payment settles the oldest POs first', async ({ page, request }) => {
  const id = `sup-old-${Date.now()}`;
  const name = `Bulk Oldest ${Date.now()}`;
  await request.post('/api/suppliers', { data: { id, name } });

  // Created newest first, so creation order cannot pass for due-date order.
  const orders = [
    { ref: `PO-NEW-${id}`, date: '2026-12-20', status: 'Approved' },
    { ref: `PO-MID-${id}`, date: '2026-12-10', status: 'Approved' },
    { ref: `PO-PEND-${id}`, date: '2026-12-05', status: '' },
    { ref: `PO-OLD-${id}`, date: '2026-12-01', status: 'Received' },
  ];
  for (const { ref, date, status } of orders) {
    const created = await request.post('/api/purchase-orders', {
      data: {
        supplierId: id, supplierName: name, date: `${date}T04:00:00.000Z`, reference: ref,
        purchaseType: status === 'Received' ? 'Receive' : 'Order', status: 'Pending',
        paymentMethod: TEST_PAYMENT_METHOD.name, receiveToWarehouse: TEST_WAREHOUSE.id,
        items: [{ productId: PO_PRODUCT.id, productName: PO_PRODUCT.name, quantity: 1, cost: 100.1, discount: 0, discountType: 'amount' }],
      },
    });
    expect(created.ok()).toBeTruthy();
    if (status === 'Approved') {
      const poId = (await created.json()).data.id;
      expect((await request.patch(`/api/purchase-orders/${poId}`, { data: { status } })).ok()).toBeTruthy();
    }
  }

  const total = Number((await (await request.get(`/api/purchase-orders?search=${orders[0].ref}&limit=5`)).json()).data[0].total);
  const dialog = await openBulk(page, [name]);
  await dialog.getByRole('spinbutton').first().fill((total * 2.5).toFixed(2));
  await dialog.getByRole('button', { name: 'Pay 1 Supplier' }).click();
  await expect(dialog).toBeHidden();

  // OLD and PEND in full, half of MID, nothing on NEW.
  const statusOf = async (ref: string) =>
    (await (await request.get(`/api/purchase-orders?search=${ref}&limit=5`)).json()).data[0].status;
  expect(await statusOf(orders[3].ref)).toBe('Paid');
  expect(await statusOf(orders[2].ref)).toBe('Pending');
  expect(await statusOf(orders[1].ref)).toBe('Partially Paid');
  expect(await statusOf(orders[0].ref)).toBe('Approved');

  await page.goto('/suppliers/balance');
  await historyRow(page, name).getByRole('button', { name: 'Open menu' }).click({ timeout: 60_000 });
  await page.getByRole('menuitem', { name: 'Make Payment' }).click();
  await expect(dialog.getByText(orders[0].ref)).toBeVisible();
  await expect(dialog.getByText(orders[1].ref)).toBeVisible();
  await expect(dialog.getByText(orders[2].ref)).toHaveCount(0);
  await expect(dialog.getByText(orders[3].ref)).toHaveCount(0);
  await expect(page.getByText(/Advance credit available/)).toHaveCount(0);

  // Paid and already received must not be received again; part-paid still can be.
  const receivable = async (ref: string) => {
    await page.goto('/purchases');
    await page.getByRole('row').filter({ hasText: ref }).getByRole('button', { name: 'Open menu' }).click({ timeout: 60_000 });
    await expect(page.getByRole('menuitem', { name: 'View Details' })).toBeVisible();
    return page.getByRole('menuitem', { name: 'Receive Items' }).count();
  };
  expect(await receivable(orders[3].ref)).toBe(0);
  expect(await receivable(orders[1].ref)).toBe(1);
});
