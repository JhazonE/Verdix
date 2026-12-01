import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { seedSession, DEFAULT_ADMIN } from './helpers/auth';
import { testQuery, resetPosState } from './helpers/db';
import { TEST_USERS, TEST_BRAND, TEST_CATEGORY, TEST_UNIT, TEST_TERMINAL } from './fixtures/test-data';

/**
 * Package products, end to end (DB-backed): create -> sell -> void -> unavailable.
 *
 * A package ("Noche Buena") is one sellable line that holds no stock of its own;
 * selling it deducts its components. The package itself is created through the
 * real Add Product dialog (its Package toggle + Package Contents tab). The two
 * component products are seeded straight into verdix_test, as the other
 * product specs do: what is under test here is the package, not standard-
 * product creation.
 *
 * The test is one serial story. Each step builds on the previous step's state,
 * so the steps are test.step()s inside a single test rather than separate
 * tests that would depend on execution order.
 */

const cashier = TEST_USERS.cashier;

const P = 'PKGE2E';
const WH = { id: `${P}-WH`, name: 'Package E2E Warehouse' };
const SPAG = { id: `${P}-SPAG`, name: 'Package E2E Spaghetti', sku: `${P}-SPAG-SKU`, barcode: '4890000000011', stock: 10 };
const CHEESE = { id: `${P}-CHEESE`, name: 'Package E2E Cheese', sku: `${P}-CHEESE-SKU`, barcode: '4890000000028', stock: 5 };
const PKG = { name: 'Noche Buena', barcode: '4890000000035', price: 999 };

const ALL_PRODUCT_IDS = [SPAG.id, CHEESE.id];

async function cleanup() {
  const pkgs: any[] = await testQuery('SELECT id FROM products WHERE name = ? OR barcode = ? OR id IN (?)', [PKG.name, PKG.barcode, ALL_PRODUCT_IDS]);
  const ids = [...ALL_PRODUCT_IDS, ...pkgs.map((p) => p.id)];
  await testQuery('DELETE FROM sale_item_package_components WHERE component_product_id IN (?)', [ids]);
  await testQuery('DELETE FROM sale_items WHERE product_id IN (?)', [ids]);
  await testQuery('DELETE FROM product_package_components WHERE package_product_id IN (?) OR component_product_id IN (?)', [ids, ids]);
  await testQuery('DELETE FROM stock_movements WHERE product_id IN (?)', [ids]);
  await testQuery('DELETE FROM inventory_batches WHERE product_id IN (?)', [ids]);
  await testQuery('DELETE FROM product_selling_units WHERE product_id IN (?)', [ids]);
  await testQuery('DELETE FROM products WHERE id IN (?)', [ids]);
  await testQuery('DELETE FROM warehouses WHERE id = ?', [WH.id]);
}

async function seedComponent(c: typeof SPAG) {
  await testQuery(
    `INSERT INTO products (id, name, description, category, brand, sku, barcode, stock, price, cost, unit_of_measure, type, warehouse_id, availability)
     VALUES (?, ?, 'Package e2e component', ?, ?, ?, ?, ?, 50, 30, 'Piece', 'standard', ?, 'Available')`,
    [c.id, c.name, TEST_CATEGORY.name, TEST_BRAND.name, c.sku, c.barcode, c.stock, WH.id],
  );
  await testQuery(
    `INSERT INTO product_selling_units (id, product_id, name, barcode, factor, cost, price, is_base)
     VALUES (?, ?, 'Piece', ?, 1, 30, 50, 1)`,
    [`${c.id}-U`, c.id, c.barcode],
  );
  // FIFO costing draws from batches; give each component one that covers its stock.
  await testQuery(
    `INSERT INTO inventory_batches (id, product_id, received_date, quantity_in, quantity_remaining, unit_cost, selling_price, source_type)
     VALUES (?, ?, CURDATE(), ?, ?, 30, 50, 'purchase')`,
    [`${c.id}-BATCH`, c.id, c.stock, c.stock],
  );
}

async function stockOf(id: string): Promise<number> {
  const rows = await testQuery('SELECT stock FROM products WHERE id = ?', [id]);
  return Number(rows[0].stock);
}

async function posLogin(page: Page) {
  await page.goto('/pos');
  await expect(page.getByRole('heading', { name: /cashier login/i })).toBeVisible();
  await page.getByLabel('Username').fill(cashier.username);
  await page.getByLabel('Password').fill(cashier.password);
  await page.getByRole('button', { name: /login to pos/i }).click();
}

async function startShift(page: Page) {
  await expect(page.getByRole('heading', { name: /start new shift/i })).toBeVisible();
  await page.getByRole('button', { name: /start shift/i }).click();
  await expect(page.getByPlaceholder(/scan barcode or enter product sku/i)).toBeVisible();
}

/** Scan a barcode into the POS input. */
async function scan(page: Page, code: string) {
  const input = page.getByPlaceholder(/scan barcode or enter product sku/i);
  await input.fill(code);
  await input.press('Enter');
}

/**
 * POS loads its product list asynchronously, so a scan that lands too early
 * finds nothing. Retry the scan until the line shows up in the cart.
 */
async function scanUntilInCart(page: Page, code: string, name: string) {
  await expect(async () => {
    await scan(page, code);
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
}

test.describe('Package products', () => {
  // A wrong selector should fail in seconds, not sit out the whole test timeout.
  test.use({ actionTimeout: 20_000 });

  test.beforeEach(async () => {
    await cleanup();
    await resetPosState();
    // verdix_test is cloned from the developer's own schema AND settings, and a
    // dev database can have browser POS switched off (Developer Options), which
    // would replace /pos with a "POS Unavailable in Browser" notice. This test
    // drives POS in a browser, so make sure it is on - in the test DB only.
    await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
    await testQuery('INSERT INTO warehouses (id, name) VALUES (?, ?)', [WH.id, WH.name]);
    await seedComponent(SPAG);
    await seedComponent(CHEESE);
  });

  test.afterEach(async () => {
    await cleanup();
  });

  test('create -> sell -> void -> unavailable', async ({ page, browser }) => {
    test.setTimeout(240_000);
    let packageId = '';
    let pos: Page;

    await test.step('create the package through the Add Product dialog', async () => {
      await seedSession(page, DEFAULT_ADMIN);
      await page.goto('/products');
      await page.getByRole('button', { name: 'Add Product' }).first().click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('Add New Product')).toBeVisible();

      await dialog.getByRole('button', { name: 'Package', exact: true }).click();

      // Basic Info
      await dialog.getByLabel('Product Name').fill(PKG.name);
      await dialog.getByLabel(/^Description/).fill('Spaghetti and cheese gift bundle');
      await dialog.getByLabel('Brand', { exact: true }).click();
      await page.getByRole('option', { name: TEST_BRAND.name }).click();
      await dialog.getByLabel('Category', { exact: true }).click();
      await page.getByRole('option', { name: TEST_CATEGORY.name }).click();

      // Package Contents
      await dialog.getByRole('tab', { name: 'Package Contents' }).click();
      await dialog.getByRole('combobox', { name: /^Warehouse/ }).click();
      await page.getByRole('option', { name: WH.name }).click();
      await dialog.getByRole('combobox', { name: /^Unit of Measure/ }).click();
      await page.getByRole('option', { name: TEST_UNIT.name, exact: true }).click();
      await dialog.getByRole('textbox', { name: /^Barcode/ }).fill(PKG.barcode);

      for (const component of [SPAG, CHEESE]) {
        await dialog.getByPlaceholder(/search a product by name or barcode/i).fill(component.name);
        await dialog.getByRole('button', { name: new RegExp(component.name) }).click();
      }
      // Two rows, quantity 1 each. The price goes on the default price level.
      await expect(dialog.getByLabel('Quantity')).toHaveCount(2);
      await dialog.getByRole('spinbutton').first().fill(String(PKG.price));

      await dialog.getByRole('button', { name: 'Add Product' }).click();
      await expect(dialog).toBeHidden();

      await expect(async () => {
        const rows: any[] = await testQuery(
          `SELECT id, type, stock, warehouse_id FROM products WHERE name = ?`, [PKG.name]);
        expect(rows).toHaveLength(1);
        expect(rows[0].type).toBe('package');
        expect(Number(rows[0].stock)).toBe(0);
        expect(rows[0].warehouse_id).toBe(WH.id);
        packageId = rows[0].id;
      }).toPass({ timeout: 15_000 });

      const recipe: any[] = await testQuery(
        'SELECT component_product_id AS c, quantity AS q FROM product_package_components WHERE package_product_id = ? ORDER BY sort_order',
        [packageId],
      );
      expect(recipe.map((r) => r.c).sort()).toEqual([CHEESE.id, SPAG.id].sort());
      expect(recipe.every((r) => Number(r.q) === 1)).toBe(true);
    });

    await test.step('sell one at POS for cash: one line, Noche Buena 999.00', async () => {
      // POS has its own cashier login; use a fresh browser context so the admin
      // session used above cannot interfere with it.
      const posContext = await browser.newContext();
      // The seeded terminal is matched by IP 127.0.0.1, but 'localhost' resolves
      // to ::1 here, so POS would stop on its "Which Terminal Is This?" prompt.
      // Pre-selecting the terminal is exactly what that prompt persists.
      await posContext.addInitScript((terminalId) => {
        try { localStorage.setItem('pos_terminal_id', terminalId); } catch {}
      }, TEST_TERMINAL.id);
      pos = await posContext.newPage();
      await posLogin(pos);
      await startShift(pos);
      await scanUntilInCart(pos, PKG.barcode, PKG.name);

      // One line only: the package, never its components.
      await expect(pos.getByText(PKG.name)).toHaveCount(1);
      await expect(pos.getByText(SPAG.name)).toHaveCount(0);
      await expect(pos.getByText(/999\.00/).first()).toBeVisible();

      const barcode = pos.getByPlaceholder(/scan barcode or enter product sku/i);
      await barcode.click();
      await barcode.press('Enter');
      await expect(pos.getByText(/tender payment/i)).toBeVisible();
      await pos.getByRole('button', { name: /confirm payment/i }).click();
      await expect(pos.getByText(/saved successfully/i)).toBeVisible({ timeout: 20_000 });
      await pos.getByRole('button', { name: /no, skip/i }).click();
      await expect(pos.getByText(/cart is empty/i)).toBeVisible();

      const items: any[] = await testQuery(
        'SELECT product_name, quantity, price FROM sale_items WHERE product_id = ?', [packageId]);
      expect(items).toHaveLength(1);
      expect(items[0].product_name).toBe(PKG.name);
      expect(Number(items[0].quantity)).toBe(1);
      expect(Number(items[0].price)).toBe(PKG.price);
    });

    await test.step('components dropped to 9 and 4; the package shows 4 available', async () => {
      expect(await stockOf(SPAG.id)).toBe(SPAG.stock - 1);
      expect(await stockOf(CHEESE.id)).toBe(CHEESE.stock - 1);
      expect(await stockOf(packageId)).toBe(0); // it never holds stock of its own

      const inventory = await page.context().newPage();
      await seedSession(inventory, DEFAULT_ADMIN);
      await inventory.goto('/inventory');
      await inventory.getByPlaceholder(/search products by name or barcode/i).fill(PKG.name);
      const card = inventory
        .getByRole('heading', { name: PKG.name })
        .locator('xpath=ancestor::div[contains(@class,"relative")][1]');
      await expect(card.getByText('Package', { exact: true })).toBeVisible();
      await expect(card.getByText('4', { exact: true }).first()).toBeVisible();
      // Derived stock reads neutral: never an Out / Low colour label.
      await expect(card.getByText('Out of Stock')).toBeHidden();
      await expect(card.getByText('Low Stock')).toBeHidden();

      // No stock-changing actions on a package.
      await card.getByRole('button', { name: 'Actions' }).click();
      await expect(inventory.getByRole('menuitem', { name: 'Adjust Stock' })).toBeHidden();
      await expect(inventory.getByRole('menuitem', { name: 'Transfer Stock' })).toBeHidden();
      await inventory.close();
    });

    await test.step('void the sale at POS: components are back to 10 and 5', async () => {
      await pos.getByRole('button', { name: /post void/i }).click();
      // The only transaction in the shift is the one just sold. The list loads
      // asynchronously, so wait for its row rather than the heading.
      await pos.getByRole('button').filter({ hasText: /999.00/ }).first().click();
      await pos.locator('#void-reason').fill('E2E package void');
      await pos.getByRole('button', { name: 'Void Transaction' }).click();

      await expect(async () => {
        const sale: any[] = await testQuery(
          `SELECT st.status FROM sales_transactions st JOIN sale_items si ON si.sale_id = st.id WHERE si.product_id = ?`,
          [packageId]);
        expect(String(sale[0].status).toLowerCase()).toBe('voided');
      }).toPass({ timeout: 20_000 });

      expect(await stockOf(SPAG.id)).toBe(SPAG.stock);
      expect(await stockOf(CHEESE.id)).toBe(CHEESE.stock);
      expect(await stockOf(packageId)).toBe(0);
    });

    await test.step('a component marked Unavailable blocks the package, naming it', async () => {
      await testQuery(`UPDATE products SET availability = 'Unavailable' WHERE id = ?`, [CHEESE.id]);

      // Reload so POS reads the new availability rather than a cached product list.
      await pos.reload();
      const input = pos.getByPlaceholder(/scan barcode or enter product sku/i);
      await expect(input).toBeVisible({ timeout: 20_000 });
      await expect(async () => {
        await scan(pos, PKG.barcode);
        await expect(pos.getByText(`${CHEESE.name} is marked unavailable and cannot be sold.`).first())
          .toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 20_000 });
      await expect(pos.getByText('Item Unavailable').first()).toBeVisible();
      // Nothing was added to the cart.
      await expect(pos.getByText(PKG.name)).toHaveCount(0);
    });
  });
});
