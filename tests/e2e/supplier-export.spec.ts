import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { seedSession } from './helpers/auth';
import { seedSupplierWithHistory } from './helpers/db';

test('supplier export totals match the Balance to Supplier page', async ({ page, request }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const name = `Export Co ${stamp}`;
  const company = `Holdings ${stamp}`;
  await seedSupplierWithHistory(`sup-exp-${stamp}`, name, company);
  await seedSession(page);

  // Searching by company finds the supplier on the list, so it must export it too.
  const { data } = await (await request.get(`/api/suppliers/export?search=${encodeURIComponent(company)}&hasBalance=true`)).json();
  expect(data).toHaveLength(1);
  expect(data[0]).toMatchObject({ totalPurchases: 3000, totalPayments: 1500, totalCreditMemos: 200, balance: 1300 });

  await page.goto('/suppliers/balance');
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('1,300.00', { timeout: 60_000 });

  await page.goto('/suppliers/list');
  const download = async (item: string) => {
    await page.getByRole('button', { name: 'Export' }).click({ timeout: 60_000 });
    const file = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: item }).click();
    return (await file).path();
  };

  const [header, ...rows] = readFileSync(await download('Export as CSV'), 'utf8').split(/\r?\n/);
  expect(header).toContain('Total Purchases,Total Payments,Credit Memos,Balance');
  expect(rows.find((row) => row.startsWith(name))).toMatch(/,3000\.00,1500\.00,200\.00,1300\.00$/);

  const pdf = readFileSync(await download('Export as PDF'), 'latin1');
  for (const text of ['Credits', '3,000.00', '1,500.00', '200.00', '1,300.00']) expect(pdf).toContain(`(${text})`);
});
