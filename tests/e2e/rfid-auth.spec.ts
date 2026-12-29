import { test, expect, type Page } from '@playwright/test';
import { TEST_USERS, TEST_PRODUCTS, TEST_TERMINAL } from './fixtures/test-data';
import { resetPosState, testQuery } from './helpers/db';

/**
 * RFID sa mga POS authentication: i-register sa User Management, i-tap sa auth dialog.
 * Ang reader mo-type sa numero ug mopislit ug Enter, mao na ang gi-simulate dinhi.
 */

const { admin, cashier } = TEST_USERS;
const product = TEST_PRODUCTS[0];
const ADMIN_CARD = '0012345678';
const CASHIER_CARD = '0099998888';

const barcodeInput = (page: Page) => page.getByPlaceholder(/scan barcode or enter product sku/i);
const authDialog = (page: Page) => page.getByRole('dialog', { name: /edit quantity authorization/i });

async function tapCard(page: Page, code: string) {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

async function openQtyAuth(page: Page) {
  await page.addInitScript(id => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  await page.goto('/pos');
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
  await page.getByRole('button', { name: /start shift/i }).click();
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeHidden();
  await expect(async () => {
    await barcodeInput(page).fill(product.barcode);
    await barcodeInput(page).press('Enter');
    await expect(page.locator('[id^="pos-item-"]').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTitle(/edit quantity \(f6\)/i).click();
  await expect(authDialog(page)).toBeVisible();
  await expect(page.locator('#admin-username')).toBeFocused();
}

const setCard = (request: any, user: typeof admin, rfidCode: string | null) =>
  request.put(`/api/users/${user.uid}`, {
    data: { username: user.username, displayName: user.displayName, userType: user.userType, rfidCode },
  });

test.describe('RFID authentication', () => {
  test.beforeEach(async ({ request }) => {
    await request.get('/api/pos-settings');
    await resetPosState();
    await testQuery(
      `UPDATE pos_settings SET enable_browser_pos = 1, enable_edit_qty_auth = 1,
         edit_qty_auth_username = 'qtyauth', edit_qty_auth_password = 'secret123'`,
    );
    await testQuery('UPDATE users SET disabled = 0 WHERE uid = ?', [admin.uid]);
    expect((await setCard(request, admin, ADMIN_CARD)).ok()).toBe(true);
    expect((await setCard(request, cashier, CASHIER_CARD)).ok()).toBe(true);
  });

  test.afterAll(async () => {
    await testQuery('UPDATE pos_settings SET enable_edit_qty_auth = 0');
    await testQuery('UPDATE users SET rfid_code = NULL, disabled = 0');
  });

  test('API: approver ra ang ma-approve, ug dili mogawas ang tibuok numero', async ({ request }) => {
    const tap = (rfidCode: string) => request.post('/api/auth/rfid', { data: { rfidCode, purpose: 'Test' } });

    const ok = await tap(ADMIN_CARD);
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toEqual({ uid: admin.uid, displayName: admin.displayName });
    expect((await tap(CASHIER_CARD)).status()).toBe(403);
    expect((await tap('0000000000')).status()).toBe(401);
    expect((await tap('')).status()).toBe(400);

    await testQuery('UPDATE users SET disabled = 1 WHERE uid = ?', [admin.uid]);
    expect((await tap(ADMIN_CARD)).status()).toBe(403);

    const list = await (await request.get('/api/users')).text();
    expect(list).toContain('"rfidLast4":"5678"');
    expect(list).not.toContain(ADMIN_CARD);

    const logs = (await testQuery(
      "SELECT description FROM user_activity_logs WHERE action LIKE 'RFID_AUTH%'",
    )) as any[];
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(ADMIN_CARD);
  });

  test('API: usa ka card, usa ra ka user; walay rfidCode = walay usab; null = tangtang', async ({ request }) => {
    const dup = await setCard(request, cashier, ADMIN_CARD);
    expect(dup.status()).toBe(409);
    expect((await dup.json()).error).toMatch(/already registered/i);
    expect((await setCard(request, cashier, '123')).status()).toBe(400);

    const card = async () =>
      ((await testQuery('SELECT rfid_code FROM users WHERE uid = ?', [admin.uid])) as any[])[0].rfid_code;
    const { uid, username, displayName, userType } = admin;
    await request.put(`/api/users/${uid}`, { data: { username, displayName, userType } });
    expect(await card()).toBe(ADMIN_CARD);
    await setCard(request, admin, null);
    expect(await card()).toBeNull();
  });

  test('POS: ang card sa admin mo-approve bisan naay fixed credentials', async ({ page }) => {
    await openQtyAuth(page);
    await tapCard(page, ADMIN_CARD);
    await expect(authDialog(page)).toBeHidden();
    await expect(page.locator('input[id^="pos-qty-"]')).toBeVisible();
  });

  test('POS: ang card sa cashier balibaran, ug mogana gihapon ang username/password', async ({ page }) => {
    await openQtyAuth(page);
    await tapCard(page, CASHIER_CARD);
    await expect(authDialog(page).getByText(/do not have permission/i)).toBeVisible();
    await expect(page.locator('#admin-username')).toHaveValue('');

    await page.locator('#admin-username').fill('qtyauth');
    await page.locator('#admin-password').fill('secret123');
    await page.getByRole('button', { name: /^authenticate$/i }).click();
    await expect(authDialog(page)).toBeHidden();
    await expect(page.locator('input[id^="pos-qty-"]')).toBeVisible();
  });

  test('User Management: i-register ang card pinaagi sa tap, dayon tangtangon', async ({ page, request }) => {
    await setCard(request, admin, null);
    await page.goto('/login');
    await page.getByLabel(/username/i).fill(admin.username);
    await page.getByLabel(/password/i).fill(admin.password);
    await page.getByRole('button', { name: /sign in|log ?in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    const openEdit = async () => {
      await page.goto('/user-management');
      const row = page.getByRole('row').filter({ hasText: admin.username });
      await row.getByRole('button', { name: /user actions/i }).click();
      await page.getByRole('menuitem', { name: /edit user/i }).click();
      return row;
    };

    // Makita dayon bisan mubo ang screen: ang click sa Playwright mo-scroll, mao nga kini ang gi-check.
    await page.setViewportSize({ width: 850, height: 700 });
    await page.goto('/user-management');
    await page.getByRole('button', { name: /add user$/i }).click();
    await expect(page.getByLabel(/rfid number/i)).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: 'test-results/add-user-rfid.png' });

    let row = await openEdit();
    await expect(page.getByLabel(/rfid number/i)).toBeInViewport({ ratio: 1 });
    await page.getByLabel(/rfid number/i).click();
    await tapCard(page, ADMIN_CARD);
    // Ang Enter sa reader dili mo-save sa form.
    await expect(page.getByRole('heading', { name: 'Edit User' })).toBeVisible();
    await page.getByRole('button', { name: /save changes/i }).click();
    await expect(row.getByText('RFID •••• 5678')).toBeVisible();

    row = await openEdit();
    await page.getByRole('button', { name: /remove card/i }).click();
    await page.getByRole('button', { name: /save changes/i }).click();
    await expect(page.getByRole('heading', { name: 'Edit User' })).toBeHidden();
    await expect(row.getByText(/RFID/)).toHaveCount(0);
  });
});
