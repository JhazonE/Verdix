import { test, expect } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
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
  // Log components go with their log (ON DELETE CASCADE).
  await testQuery('DELETE FROM package_assembly_logs WHERE package_product_id IN (?)', [ids]);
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

/**
 * Creates the package (SPAG + CHEESE, one of each) through the real Add Product
 * dialog and returns its id.
 */
async function createPackageViaDialog(page: Page): Promise<string> {
  let packageId = '';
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
  return packageId;
}

/**
 * A logged-in POS page with an open shift. POS has its own cashier login; a
 * fresh browser context keeps the admin session out of it.
 */
async function openPos(browser: Browser): Promise<Page> {
  const posContext = await browser.newContext();
  // The seeded terminal is matched by IP 127.0.0.1, but 'localhost' resolves
  // to ::1 here, so POS would stop on its "Which Terminal Is This?" prompt.
  // Pre-selecting the terminal is exactly what that prompt persists.
  await posContext.addInitScript((terminalId) => {
    try { localStorage.setItem('pos_terminal_id', terminalId); } catch {}
  }, TEST_TERMINAL.id);
  const pos = await posContext.newPage();
  await posLogin(pos);
  await startShift(pos);
  return pos;
}

/** Tender the current cart in cash and dismiss the print prompt. */
async function checkoutCash(pos: Page) {
  const barcode = pos.getByPlaceholder(/scan barcode or enter product sku/i);
  await barcode.click();
  await barcode.press('Enter');
  await expect(pos.getByText(/tender payment/i)).toBeVisible();
  await pos.getByRole('button', { name: /confirm payment/i }).click();
  await expect(pos.getByText(/saved successfully/i)).toBeVisible({ timeout: 20_000 });
  await pos.getByRole('button', { name: /no, skip/i }).click();
  await expect(pos.getByText(/cart is empty/i)).toBeVisible();
}

/** Void the (only / first) 999.00 sale in the shift through Post Void. */
async function postVoidFirstSale(pos: Page) {
  await pos.getByRole('button', { name: /post void/i }).click();
  // The list loads asynchronously, so wait for its row rather than the heading.
  await pos.getByRole('button').filter({ hasText: /999.00/ }).first().click();
  await pos.locator('#void-reason').fill('E2E package void');
  await pos.getByRole('button', { name: 'Void Transaction' }).click();
}

/** An Inventory page (admin) filtered to the package, and the package's card. */
async function openInventoryCard(page: Page) {
  const inventory = await page.context().newPage();
  await seedSession(inventory, DEFAULT_ADMIN);
  await inventory.goto('/inventory');
  await inventory.getByPlaceholder(/search products by name or barcode/i).fill(PKG.name);
  const card = inventory
    .getByRole('heading', { name: PKG.name })
    .locator('xpath=ancestor::div[contains(@class,"relative")][1]');
  await expect(card.getByText('Package', { exact: true })).toBeVisible();
  return { inventory, card };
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
      packageId = await createPackageViaDialog(page);
    });

    await test.step('sell one at POS for cash: one line, Noche Buena 999.00', async () => {
      pos = await openPos(browser);
      await scanUntilInCart(pos, PKG.barcode, PKG.name);

      // One line only: the package, never its components.
      await expect(pos.getByText(PKG.name)).toHaveCount(1);
      await expect(pos.getByText(SPAG.name)).toHaveCount(0);
      await expect(pos.getByText(/999\.00/).first()).toBeVisible();

      await checkoutCash(pos);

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
      expect(await stockOf(packageId)).toBe(0); // nothing wrapped: it all came from components

      const { inventory, card } = await openInventoryCard(page);
      await expect(card.getByText('4', { exact: true }).first()).toBeVisible();
      await expect(card.getByTestId('package-availability')).toHaveText('Available: 4 (from components)');
      // Derived stock reads neutral: never an Out / Low colour label.
      await expect(card.getByText('Out of Stock')).toBeHidden();
      await expect(card.getByText('Low Stock')).toBeHidden();

      // Wrapped stock can be adjusted and counted, and assembled; it is never
      // transferred or given an expiry of its own.
      await card.getByRole('button', { name: 'Actions' }).click();
      await expect(inventory.getByRole('menuitem', { name: 'Adjust Stock' })).toBeVisible();
      await expect(inventory.getByRole('menuitem', { name: 'Physical Count' })).toBeVisible();
      await expect(inventory.getByRole('menuitem', { name: 'Assemble', exact: true })).toBeVisible();
      await expect(inventory.getByRole('menuitem', { name: 'Disassemble', exact: true })).toBeVisible();
      await expect(inventory.getByRole('menuitem', { name: 'Transfer Stock' })).toBeHidden();
      await expect(inventory.getByRole('menuitem', { name: 'Set Expiration' })).toBeHidden();
      await inventory.close();
    });

    await test.step('void the sale at POS: components are back to 10 and 5', async () => {
      await postVoidFirstSale(pos);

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

  test('assemble -> sell wrapped -> void -> unavailable component -> disassemble', async ({ page, browser }) => {
    test.setTimeout(300_000);
    let packageId = '';
    let pos: Page;

    const logRows = async (): Promise<any[]> =>
      testQuery(
        'SELECT id, direction, quantity, unit_cost FROM package_assembly_logs WHERE package_product_id = ? ORDER BY created_at, id',
        [packageId],
      );

    await test.step('create the package (SPAG 10, CHEESE 5, one of each per package)', async () => {
      packageId = await createPackageViaDialog(page);
    });

    await test.step('assemble 2 from the Inventory card', async () => {
      const { inventory, card } = await openInventoryCard(page);
      // Nothing wrapped yet: 5 from components (min(10, 5) with a 1:1 recipe).
      await expect(card.getByTestId('package-availability')).toHaveText('Available: 5 (from components)');

      await card.getByRole('button', { name: 'Actions' }).click();
      await inventory.getByRole('menuitem', { name: 'Assemble', exact: true }).click();
      const dialog = inventory.getByTestId('package-assemble-dialog');
      await expect(dialog.getByRole('heading', { name: `Assemble ${PKG.name}` })).toBeVisible();
      // The preview reads each component's current stock from the server.
      await expect(dialog.getByTestId('package-assembly-preview-row')).toHaveCount(2);

      await dialog.getByLabel('Quantity to assemble').fill('2');
      const spagRow = dialog.getByTestId('package-assembly-preview-row').filter({ hasText: SPAG.name });
      const cheeseRow = dialog.getByTestId('package-assembly-preview-row').filter({ hasText: CHEESE.name });
      await expect(spagRow).toContainText('10 → 8');
      await expect(cheeseRow).toContainText('5 → 3');

      await dialog.getByTestId('package-assemble-submit').click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });
      await expect(inventory.getByText(`Assembled 2 ${PKG.name}`).first()).toBeVisible();

      // The DB: components 8 / 3, package 2 wrapped, exactly one assembly log.
      expect(await stockOf(SPAG.id)).toBe(8);
      expect(await stockOf(CHEESE.id)).toBe(3);
      expect(await stockOf(packageId)).toBe(2);
      const logs = await logRows();
      expect(logs).toHaveLength(1);
      expect(logs[0].direction).toBe('assemble');
      expect(Number(logs[0].quantity)).toBe(2);
      // Both components' batches cost 30 each: 60 per package.
      expect(Number(logs[0].unit_cost)).toBe(60);
      const logComponents: any[] = await testQuery(
        'SELECT component_product_id AS c, quantity_base AS q FROM package_assembly_log_components WHERE log_id = ? ORDER BY component_product_id',
        [logs[0].id],
      );
      expect(logComponents.map((r) => [r.c, Number(r.q)])).toEqual(
        [[CHEESE.id, 2], [SPAG.id, 2]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );

      // Inventory, refetched after the assembly: 2 wrapped + min(8, 3) = 3 more
      // from the components = 5 available.
      await expect(card.getByTestId('package-availability'))
        .toHaveText('Available: 5 (2 wrapped + 3 from components)', { timeout: 15_000 });
      await inventory.close();
    });

    await test.step('sell 1 at POS: only the wrapped stock moves (2 -> 1, components 8 / 3)', async () => {
      pos = await openPos(browser);
      await scanUntilInCart(pos, PKG.barcode, PKG.name);
      await checkoutCash(pos);

      expect(await stockOf(packageId)).toBe(1);
      expect(await stockOf(SPAG.id)).toBe(8);
      expect(await stockOf(CHEESE.id)).toBe(3);

      // The sale's snapshot: one row, the package's own (wrapped) part.
      const snap: any[] = await testQuery(
        `SELECT pc.component_product_id AS c, pc.quantity_base AS q
           FROM sale_item_package_components pc
           JOIN sale_items si ON si.id = pc.sale_item_id
          WHERE si.product_id = ?`,
        [packageId],
      );
      expect(snap).toHaveLength(1);
      expect(snap[0].c).toBe(packageId);
      expect(Number(snap[0].q)).toBe(1);
    });

    await test.step('void it: the package is back to 2, components still 8 / 3', async () => {
      await postVoidFirstSale(pos);
      await expect(async () => {
        const sale: any[] = await testQuery(
          `SELECT st.status FROM sales_transactions st JOIN sale_items si ON si.sale_id = st.id WHERE si.product_id = ?`,
          [packageId]);
        expect(String(sale[0].status).toLowerCase()).toBe('voided');
      }).toPass({ timeout: 20_000 });

      expect(await stockOf(packageId)).toBe(2);
      expect(await stockOf(SPAG.id)).toBe(8);
      expect(await stockOf(CHEESE.id)).toBe(3);
    });

    await test.step('CHEESE Unavailable: wrapped stock still sells, beyond it is refused naming CHEESE', async () => {
      await testQuery(`UPDATE products SET availability = 'Unavailable' WHERE id = ?`, [CHEESE.id]);

      // Sell one wrapped package while CHEESE is Unavailable (2 wrapped cover it).
      await pos.reload();
      await expect(pos.getByPlaceholder(/scan barcode or enter product sku/i)).toBeVisible({ timeout: 20_000 });
      await scanUntilInCart(pos, PKG.barcode, PKG.name);
      await checkoutCash(pos);
      expect(await stockOf(packageId)).toBe(1);
      expect(await stockOf(SPAG.id)).toBe(8);
      expect(await stockOf(CHEESE.id)).toBe(3);

      // Fresh product data (1 wrapped). The first package fits the wrapped
      // stock; a second in the same cart would need CHEESE, so it is refused.
      await pos.reload();
      await expect(pos.getByPlaceholder(/scan barcode or enter product sku/i)).toBeVisible({ timeout: 20_000 });
      await scanUntilInCart(pos, PKG.barcode, PKG.name);
      await expect(pos.getByText(`${CHEESE.name} is marked unavailable and cannot be sold.`)).toHaveCount(0);
      await scan(pos, PKG.barcode);
      await expect(pos.getByText(`${CHEESE.name} is marked unavailable and cannot be sold.`).first())
        .toBeVisible({ timeout: 10_000 });
      await expect(pos.getByText('Item Unavailable').first()).toBeVisible();
      // Still one line of the package in the cart; nothing more sold.
      await expect(pos.getByText(PKG.name)).toHaveCount(1);
      expect(await stockOf(packageId)).toBe(1);
    });

    await test.step('disassemble 1: components back up by one recipe (9 / 4), package 0', async () => {
      const { inventory, card } = await openInventoryCard(page);
      await card.getByRole('button', { name: 'Actions' }).click();
      await inventory.getByRole('menuitem', { name: 'Disassemble', exact: true }).click();
      const dialog = inventory.getByTestId('package-disassemble-dialog');
      await expect(dialog.getByRole('heading', { name: `Disassemble ${PKG.name}` })).toBeVisible();
      await expect(dialog.getByTestId('package-assembly-preview-row')).toHaveCount(2);

      await dialog.getByLabel('Quantity to disassemble').fill('1');
      await dialog.getByTestId('package-disassemble-submit').click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });

      expect(await stockOf(SPAG.id)).toBe(9);
      expect(await stockOf(CHEESE.id)).toBe(4);
      expect(await stockOf(packageId)).toBe(0);
      const logs = await logRows();
      expect(logs.map((l) => [l.direction, Number(l.quantity)])).toEqual([['assemble', 2], ['disassemble', 1]]);
      await inventory.close();
    });
  });
});
