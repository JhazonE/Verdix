import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { seedSession, DEFAULT_ADMIN } from './helpers/auth';
import { testQuery, resetPosState } from './helpers/db';
import { TEST_TERMINAL, TEST_USERS, TEST_WAREHOUSE } from './fixtures/test-data';

/**
 * Service product type (DB-backed) — mga services (labor, delivery fee, repair)
 * mo-benta nga walay stock tracking, FIFO batches, o stock movements.
 *
 * Ang labing importante nga assertion mao ang #2 sa ubos — ang usa ka service sale
 * dapat dili mohilabot sa stock, apan kinahanglan mo-record gihapon sa cost_at_sale
 * (gikan sa products.cost, batch_source NULL), kay ang profit reporting mo-basa sa
 * maong column ug dili makaila kung service ba o standard good.
 *
 * Naggamit ug parehas nga structure/helpers sa add-product-approval.spec.ts ug
 * product-edit-delete.spec.ts (openRowMenu pattern) ug pos-sale.spec.ts (cashier
 * login → start shift → barcode add → tender), kay ang /pos naay kaugalingong
 * PosLoginForm nga BULAG sa mock-user-session gamit sa ubang protected routes.
 */

const cashier = TEST_USERS.cashier;

async function posLogin(page: Page) {
  // Sirado by default ang POS sa browser, ug walay IP match ang test browser,
  // mao nga i-pili daan ang terminal.
  await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  await page.addInitScript((id) => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  await page.goto('/pos');
  await expect(page.getByRole('heading', { name: /cashier login/i })).toBeVisible();
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
}

async function startShift(page: Page) {
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: /start shift/i }).click();
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeHidden({ timeout: 60_000 });
  await expect(page.getByPlaceholder(/scan barcode or enter product sku/i)).toBeVisible();
}

/** I-add ang product pinaagi sa barcode (retry kay async ang product load). */
async function addProductByBarcode(page: Page, code: string, name: string) {
  const barcode = page.getByPlaceholder(/scan barcode or enter product sku/i);
  await expect(async () => {
    await barcode.fill(code);
    await barcode.press('Enter');
    await expect(page.locator('[id^="pos-item-"]').first()).toContainText(name, { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
}

/** I-checkout pinaagi sa empty-barcode+Enter → TenderDialog → Confirm Payment. */
async function checkoutCash(page: Page) {
  const barcode = page.getByPlaceholder(/scan barcode or enter product sku/i);
  await barcode.click();
  await barcode.press('Enter');
  await expect(page.getByText(/tender payment/i)).toBeVisible();
  await page.getByRole('button', { name: /confirm payment/i }).click();
}

test.describe('Service product type', () => {
  const SERVICE_SKU = 'E2E-SVC-001';
  const SERVICE_NAME = 'E2E Test Service';

  /** Service nga ₱500 presyo ug ₱200 cost, uban ang base unit ug warehouse sama sa himoon sa form. */
  async function insertService(reorderPoint = 0) {
    await testQuery(
      `INSERT INTO products (id, name, description, category, brand, sku, barcode, warehouse_id, stock, reorder_point, price, cost, unit_of_measure, type)
       VALUES (?, ?, 'E2E service', 'IT Services', 'Generic', ?, ?, ?, 0, ?, 500, 200, 'Service', 'service')`,
      [SERVICE_SKU, SERVICE_NAME, SERVICE_SKU, SERVICE_SKU, TEST_WAREHOUSE.id, reorderPoint]
    );
    await testQuery(
      `INSERT INTO product_selling_units (id, product_id, name, barcode, factor, cost, price, is_base)
       VALUES (?, ?, 'Service', ?, 1, 200, 500, 1)`,
      [`psu_${SERVICE_SKU}`, SERVICE_SKU, SERVICE_SKU]
    );
  }

  test.beforeEach(async ({ page }) => {
    test.setTimeout(120_000);
    await testQuery('DELETE FROM product_selling_units WHERE product_id = ?', [SERVICE_SKU]);
    await testQuery('DELETE FROM sale_items WHERE product_name = ?', [SERVICE_NAME]);
    await testQuery('DELETE FROM products WHERE sku = ? OR name = ?', [SERVICE_SKU, SERVICE_NAME]);
    await resetPosState();
  });

  test('creating a service hides all stock fields and the Conversion tab', async ({ page }) => {
    test.setTimeout(120_000);
    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/products');
    await page.getByRole('button', { name: 'Add Product' }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Add New Product')).toBeVisible();

    await dialog.getByRole('button', { name: 'Service', exact: true }).click();

    // 5 tabs → 4: Conversion disappears from both the tablist and its panel.
    await expect(dialog.getByRole('tab', { name: 'Conversion' })).toBeHidden();

    await dialog.getByRole('tab', { name: 'Inventory' }).click();
    await expect(dialog.getByLabel('Initial Stock')).toBeHidden();
    await expect(dialog.getByLabel('Reorder Point')).toBeHidden();
    await expect(dialog.getByLabel('Supplier (Optional)')).toBeHidden();
    await expect(dialog.getByLabel('Warehouse (Optional)')).toBeHidden();
    await expect(dialog.getByLabel('Shelf Locations (Optional)')).toBeHidden();
    // Ang Department nag-grupo sa mga stocked nga produkto para sa markup ug
    // reporting — walay kalabotan sa serbisyo, mao nga tago sad.
    await expect(dialog.getByLabel('Department', { exact: true })).toBeHidden();
    // Confirmed visible fields for a Service on the Inventory tab.
    await expect(dialog.getByLabel('VAT Status', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Availability', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel(/^Base Unit of Measure/)).toBeVisible();
    await expect(dialog.getByLabel('Cost', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel(/^Selling Price/)).toBeVisible({ timeout: 60_000 });

    // The Perishable toggle lives on the Loyalty tab, not Inventory — also hidden for services.
    await dialog.getByRole('tab', { name: 'Loyalty' }).click();
    await expect(dialog.getByText('Perishable', { exact: true })).toBeHidden();
  });

  test('the typed selling price is saved, whichever of price and cost is typed first', async ({ page }) => {
    test.setTimeout(120_000);
    // Ang service kaniadto walay price field: ang presyo gikan ra sa cost + markup,
    // mao nga sa 0% markup ang presyo = cost ug walay profit sa reports.
    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/products');
    await page.getByRole('button', { name: 'Add Product' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Service', exact: true }).click();
    await dialog.getByRole('tab', { name: 'Inventory' }).click();
    const price = dialog.getByLabel(/^Selling Price/);
    const cost = dialog.getByLabel('Cost', { exact: true });

    // Price first: the later cost must not replace it with cost + markup.
    await price.fill('500');
    await cost.fill('200');
    await expect(dialog.getByText('Profit per sale')).toHaveCount(0);
    await expect(price).toHaveValue('500');

    await dialog.getByLabel('Base Unit of Measure').click();
    await page.getByRole('option').first().click();
    await dialog.getByRole('tab', { name: 'Basic Info' }).click();
    await dialog.getByLabel(/^(Product )?Name/).fill(SERVICE_NAME);
    await dialog.getByLabel(/^Description/).fill('E2E service');
    await dialog.getByRole('button', { name: 'Add Product', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });

    const saved: any = await testQuery(
      'SELECT p.price, p.cost, su.price AS unit_price FROM products p JOIN product_selling_units su ON su.product_id = p.id AND su.is_base = 1 WHERE p.name = ?',
      [SERVICE_NAME]
    );
    expect(saved.length).toBe(1);
    expect(Number(saved[0].price)).toBe(500);
    expect(Number(saved[0].unit_price)).toBe(500);
    expect(Number(saved[0].cost)).toBe(200);

    // Edit shows the same price and saves a change to it.
    await page.getByPlaceholder('Search products...').fill(SERVICE_NAME);
    const row = page.getByRole('row', { name: new RegExp(SERVICE_NAME) });
    // The list refetches as the search settles, which can close an open menu.
    await expect(async () => {
      await page.keyboard.press('Escape');
      await row.getByRole('button', { name: 'Open menu' }).click({ timeout: 3_000 });
      await page.getByRole('menuitem', { name: 'Edit Product' }).click({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    const edit = page.getByRole('dialog');
    await edit.getByRole('tab', { name: 'Inventory' }).click();
    await expect(edit.getByLabel(/^Selling Price/)).toHaveValue('500');
    await edit.getByLabel(/^Selling Price/).fill('600');
    await edit.getByRole('button', { name: 'Save Changes' }).click();
    await expect(edit).toBeHidden({ timeout: 60_000 });
    const edited: any = await testQuery('SELECT price, cost FROM products WHERE name = ?', [SERVICE_NAME]);
    expect(Number(edited[0].price)).toBe(600);
    expect(Number(edited[0].cost)).toBe(200);
  });

  test('selling a service leaves stock untouched but records cost_at_sale with no batch_source', async ({ page }) => {
    await insertService();

    await posLogin(page);
    await startShift(page);
    await addProductByBarcode(page, SERVICE_SKU, SERVICE_NAME);
    await checkoutCash(page);

    await expect(page.getByText(/saved successfully/i)).toBeVisible({ timeout: 60_000 });

    const stock: any = await testQuery('SELECT stock FROM products WHERE sku = ?', [SERVICE_SKU]);
    expect(Number(stock[0].stock)).toBe(0);

    const movements: any = await testQuery(
      'SELECT COUNT(*) c FROM stock_movements WHERE product_id = ?',
      [SERVICE_SKU]
    );
    expect(Number(movements[0].c)).toBe(0);

    const items: any = await testQuery(
      'SELECT cost_at_sale, batch_source FROM sale_items WHERE product_name = ? ORDER BY created_at DESC LIMIT 1',
      [SERVICE_NAME]
    );
    expect(items.length).toBe(1);
    expect(Number(items[0].cost_at_sale)).toBe(200);
    expect(items[0].batch_source).toBeNull();

    // Ang report mismo: ₱500 nga halin, ₱200 nga cost, ₱300 nga profit — bisan
    // usbon ang cost human sa sale.
    await testQuery('UPDATE products SET cost = 450 WHERE id = ?', [SERVICE_SKU]);
    const report = await (await page.request.get(
      `/api/sales/by-product?search=${encodeURIComponent(SERVICE_NAME)}`
    )).json();
    expect(report.success, JSON.stringify(report)).toBe(true);
    expect(report.data).toHaveLength(1);
    expect(report.data[0]).toMatchObject({ totalRevenue: 500, totalCost: 200, totalProfit: 300 });
    // resetPosState nagpapas sa tanang sale, mao nga kini ra ang sulod sa petsa.
    const byDate = await (await page.request.get('/api/sales/by-date?source=pos')).json();
    expect(byDate.success, JSON.stringify(byDate)).toBe(true);
    expect(byDate.totals).toMatchObject({ transactions: 1, revenue: 500, cost: 200, profit: 300 });
  });

  test('a service with no batches never trips the oversell block', async ({ page }) => {
    // pos_settings is a single-row settings table (no key/value rows) — flip the
    // real column the checkout route reads via getBatchCostingSettings().
    await testQuery('UPDATE pos_settings SET batch_costing_oversell_block = 1');

    await insertService();

    try {
      await posLogin(page);
      await startShift(page);
      await addProductByBarcode(page, SERVICE_SKU, SERVICE_NAME);
      await checkoutCash(page);

      // A batch-exhaustion rejection surfaces as a "Stock Alert" destructive toast
      // (use-tender.ts) — must never appear for a service line.
      await expect(page.getByText('Stock Alert')).toBeHidden();
      await expect(page.getByText(/saved successfully/i)).toBeVisible({ timeout: 60_000 });
    } finally {
      // Must reset — a left-on oversell block would break other specs' sales.
      await testQuery('UPDATE pos_settings SET batch_costing_oversell_block = 0');
    }
  });

  test('services are absent from the low-stock report', async ({ page }) => {
    await insertService(10);

    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/reports/low-stock');
    await expect(page.getByRole('heading', { name: 'Low Stock Report' })).toBeVisible();
    // The API excludes p.type <> 'standard' outright, regardless of stock/reorder point.
    await expect(page.getByText(SERVICE_NAME)).toBeHidden();
  });

  test('a service reads as Available, never Out of Stock', async ({ page }) => {
    // Stock 0 is the normal, permanent state of a service. The stock ladder
    // would call that "Out of Stock", which reads as a problem to fix.
    await insertService();

    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/inventory');

    // Scope to the card by its heading, then walk up to the card element —
    // filtering on `div` alone matches inner wrappers that exclude the badge.
    const card = page
      .getByRole('heading', { name: SERVICE_NAME })
      .locator('xpath=ancestor::div[contains(@class,"relative")][1]');
    await expect(card.getByText('Available', { exact: true })).toBeVisible();
    await expect(card.getByText('Out of Stock')).toBeHidden();
  });

  test('type is read-only in Edit Product', async ({ page }) => {
    await insertService();

    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/products');
    await page.getByPlaceholder('Search products...').fill(SERVICE_NAME);

    const row = page.getByRole('row', { name: new RegExp(SERVICE_NAME) });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('menuitem', { name: 'Edit Product' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Edit Product')).toBeVisible();

    // Basic Info is the default tab — the type Badge is read-only, no toggle control.
    await expect(dialog.getByText('Service', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Cannot be changed after creation.', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Standard', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Service', exact: true })).toHaveCount(0);
  });
});
