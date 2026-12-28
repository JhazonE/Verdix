import { test, expect, type Page } from '@playwright/test';
import { TEST_USERS, TEST_PRODUCTS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';

/**
 * The POS sales lists (Recent Sales, Void, Merchandise Credit) load 20 sales at
 * a time and reach the rest by scrolling.
 */

const TOTAL = 45;
const cashier = TEST_USERS.cashier;
const product = TEST_PRODUCTS[0];
const saleId = (n: number) => `page-sale-${String(n).padStart(3, '0')}`;
const si = (n: number) => String(700000 + n);

/** Sales 1 (oldest) to TOTAL (newest); every pair shares one created_at. */
async function seedSales() {
  for (let n = 1; n <= TOTAL; n++) {
    const minutesAgo = 10 + Math.floor((TOTAL - n) / 2);
    await testQuery(
      `INSERT INTO sales_transactions (id, date, total, payment_method, reference, status, si_number, created_at)
       VALUES (?, CURDATE(), 50, 'Cash', ?, 'Paid', ?, DATE_FORMAT(NOW() - INTERVAL ? MINUTE, '%Y-%m-%d %H:%i:00'))`,
      [saleId(n), `REF-${saleId(n)}`, si(n), minutesAgo]
    );
    await testQuery(
      `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price, created_at)
       VALUES (?, ?, ?, ?, 1, 50, NOW())`,
      [`${saleId(n)}-ITEM-1`, saleId(n), product.id, `Line of ${n}`]
    );
    await testQuery(
      `INSERT INTO pos_transactions (id, sale_id, user_id, terminal_id, transaction_type, subtotal, total_amount, payment_method, order_number, si_number, created_at)
       VALUES (?, ?, ?, ?, 'sale', 50, 50, 'Cash', ?, ?, NOW())`,
      [`pt-${saleId(n)}`, saleId(n), cashier.uid, TEST_TERMINAL.id, 700000 + n, si(n)]
    );
  }
}

const newestFirst = Array.from({ length: TOTAL }, (_, i) => saleId(TOTAL - i));

test.beforeEach(async () => {
  await resetPosState();
  await seedSales();
});
test.afterAll(resetPosState);

test('pages cover every sale once, newest first, each with its own items', async ({ request }) => {
  const seen: any[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const res: any = await (await request.get(`/api/pos/recent-sales${cursor ? `?cursor=${cursor}` : ''}`)).json();
    expect(res.success).toBe(true);
    seen.push(...res.data);
    sizes.push(res.data.length);
    cursor = res.nextCursor;
  } while (cursor && sizes.length < 10);

  expect(sizes).toEqual([20, 20, 5]);
  expect(seen.map((s) => s.id)).toEqual(newestFirst);
  expect(seen.map((s) => s.items.map((i: any) => i.product.name)))
    .toEqual(newestFirst.map((id) => [`Line of ${Number(id.slice(-3))}`]));
});

test('a returned line takes no extra place, a voided sale takes none', async ({ request }) => {
  await testQuery(
    `INSERT INTO pos_transactions (id, sale_id, user_id, terminal_id, transaction_type, subtotal, total_amount, payment_method, order_number, created_at)
     VALUES ('a-return-of-45', ?, ?, ?, 'return', -50, -50, 'Cash', 799999, NOW())`,
    [saleId(45), cashier.uid, TEST_TERMINAL.id]
  );
  await testQuery(
    `INSERT INTO sale_items (id, sale_id, product_id, product_name, quantity, price, created_at)
     VALUES ('ret-45', ?, ?, 'Line of 45', -1, 50, NOW())`,
    [saleId(45), product.id]
  );
  await testQuery("UPDATE sales_transactions SET status = 'Voided' WHERE id = ?", [saleId(44)]);

  const { data } = await (await request.get('/api/pos/recent-sales')).json();
  expect(data.map((s: any) => s.id)).toEqual([saleId(45), ...newestFirst.slice(2, 21)]);
  expect(data[0].siNumber).toBe(si(45));
  expect(data[0].orderNumber).toBe(700045);
  expect([data[0].items[0].returnedQuantity, data[0].items[0].quantity]).toEqual([1, 0]);
});

test('search and dates reach sales beyond the first page', async ({ request }) => {
  const get = async (qs: string) => (await (await request.get(`/api/pos/recent-sales?${qs}`)).json()).data.map((s: any) => s.id);
  expect(await get(`query=${si(1)}`)).toEqual([saleId(1)]);
  expect(await get(`query=${saleId(3)}`)).toEqual([saleId(3)]);
  expect(await get('query=no-such-sale')).toEqual([]);
  expect(await get(`query=${si(1)}&terminalId=${TEST_TERMINAL.id}`)).toEqual([saleId(1)]);
  expect(await get(`query=${si(1)}&terminalId=another-terminal`)).toEqual([]);

  // By customer name, past the first page, and paged like any other list.
  await testQuery("INSERT INTO customers (id, name) VALUES ('paging-cust', 'Paging Customer')");
  try {
    await testQuery("UPDATE sales_transactions SET customer_id = 'paging-cust' WHERE id IN (?)", [[saleId(4), saleId(5)]]);
    expect(await get('query=paging%20cust')).toEqual([saleId(5), saleId(4)]);
  } finally {
    await testQuery("UPDATE sales_transactions SET customer_id = NULL WHERE customer_id = 'paging-cust'");
    await testQuery("DELETE FROM customers WHERE id = 'paging-cust'");
  }
  const first = await (await request.get('/api/pos/recent-sales?query=7000')).json();
  expect(await get(`query=7000&cursor=${first.nextCursor}`)).toEqual(newestFirst.slice(20, 40));

  await testQuery("UPDATE sales_transactions SET created_at = '2026-01-05 23:30:00' WHERE id = ?", [saleId(2)]);
  await testQuery("UPDATE sales_transactions SET created_at = '2026-01-06 00:00:00' WHERE id = ?", [saleId(1)]);
  expect(await get('dateFrom=2026-01-05&dateTo=2026-01-05')).toEqual([saleId(2)]);
  expect(await get('dateFrom=2026-01-05&dateTo=2026-01-06')).toEqual([saleId(1), saleId(2)]);
});

async function openPos(page: Page) {
  await testQuery('UPDATE pos_settings SET enable_browser_pos = 1, enable_void_return_auth = 0, enable_return_auth = 0, enable_recent_sales_auth = 0');
  await page.addInitScript((id) => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  await page.goto('/pos');
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
  await page.getByRole('button', { name: /start shift/i }).click();
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeHidden();
}

test('each POS dialog loads older sales as it is scrolled', async ({ page }) => {
  test.setTimeout(180_000);
  await openPos(page);
  for (const key of ['Control+5', 'Control+6', 'Control+7']) {
    await page.keyboard.press(key);
    const dialog = page.getByRole('dialog');
    const rows = dialog.getByRole('button', { name: /7000\d\d/ });
    await expect(rows).toHaveCount(20);

    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(40);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(TOTAL);
    await expect(dialog.getByRole('button', { name: /load more/i })).toHaveCount(0);

    if (key === 'Control+5') {
      // Refreshing in the background keeps the older pages, and drops a void.
      await testQuery("UPDATE sales_transactions SET status = 'Voided' WHERE id = ?", [saleId(44)]);
      await expect(rows).toHaveCount(TOTAL - 1);
      await testQuery("UPDATE sales_transactions SET status = 'Paid' WHERE id = ?", [saleId(44)]);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});
