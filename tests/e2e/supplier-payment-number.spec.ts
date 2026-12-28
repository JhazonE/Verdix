import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { seedSession } from './helpers/auth';
import { TEST_PAYMENT_METHOD, TEST_WAREHOUSE, PO_PRODUCT } from './fixtures/test-data';

// Its own supplier: Auto-Allocate pays the oldest PO, and other specs leave POs on the shared one.
const SUPPLIER = { id: `sup-num-${Date.now()}`, name: `Numbered ${Date.now()}` };

async function pay(page: Page, number: string, amount: string, reference?: string, allocatePo?: string) {
  const row = page.getByRole('row').filter({ hasText: SUPPLIER.name });
  await row.getByRole('button', { name: 'Open menu' }).click({ timeout: 90_000 });
  await page.getByRole('menuitem', { name: 'Make Payment' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('next-payment-number')).toHaveText(number);
  await dialog.getByLabel('Amount', { exact: true }).fill(amount);
  await dialog.getByLabel('Payment Method').click();
  await page.getByRole('option', { name: TEST_PAYMENT_METHOD.name, exact: true }).click();
  if (reference) await dialog.getByLabel('Reference (Optional)').fill(reference);
  if (allocatePo) {
    await expect(dialog.getByText(allocatePo)).toBeVisible();
    await dialog.getByRole('button', { name: 'Auto-Allocate' }).click();
  }
  await dialog.getByRole('button', { name: 'Record Payment' }).click();
  await expect(page.getByRole('alertdialog')).toContainText(number);
  await page.getByRole('button', { name: 'Done' }).click({ timeout: 20_000 });
}

test('each supplier payment gets the next SP number and pays its PO', async ({ page, request }) => {
  test.setTimeout(240_000);
  await seedSession(page);

  expect((await request.post('/api/suppliers', { data: SUPPLIER })).ok()).toBeTruthy();
  const poRef = `PO-SP-${Date.now()}`;
  const created = await request.post('/api/purchase-orders', {
    data: {
      supplierId: SUPPLIER.id, supplierName: SUPPLIER.name, date: new Date().toISOString(),
      reference: poRef, purchaseType: 'Order', status: 'Pending', paymentMethod: TEST_PAYMENT_METHOD.name,
      receiveToWarehouse: TEST_WAREHOUSE.id,
      items: [{ productId: PO_PRODUCT.id, productName: PO_PRODUCT.name, quantity: 1, cost: 1000, discount: 0, discountType: 'amount' }],
    },
  });
  expect(created.ok()).toBeTruthy();
  const approved = await request.patch(`/api/purchase-orders/${(await created.json()).data.id}`, { data: { status: 'Approved' } });
  expect(approved.ok()).toBeTruthy();

  const nextNumber = async () =>
    (await (await request.get('/api/transaction-references')).json()).data.next.paymentToSupplier as string;
  const first = await nextNumber();
  expect(first).toMatch(/^SP-\d{6}$/);

  await page.goto('/suppliers/balance');
  // 90.00 of 1000.00: compared as text, "90.00" >= "1000.00" marked the PO Paid.
  await pay(page, first, '90', 'CHK-555', poRef);
  const second = await nextNumber();
  expect(Number(second.slice(3))).toBe(Number(first.slice(3)) + 1);
  await pay(page, second, '50');

  const list = await (await request.get(`/api/purchase-orders?search=${poRef}&limit=5`)).json();
  expect(list.data[0].status).toBe('Partially Paid');

  await page.goto('/suppliers/payment');
  const firstRow = page.getByRole('row').filter({ hasText: first });
  await expect(firstRow).toContainText('CHK-555', { timeout: 90_000 });
  await expect(page.getByRole('row').filter({ hasText: second })).toBeVisible();

  await page.getByPlaceholder(/payment no/).fill(first);
  await expect(page.getByRole('row').filter({ hasText: second })).toHaveCount(0);
  await expect(firstRow).toBeVisible();
});
