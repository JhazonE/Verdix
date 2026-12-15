import { chromium, type Page, type Locator } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_USERS, TEST_PRODUCTS, TEST_TERMINAL } from '../../tests/e2e/fixtures/test-data';
import { seedSession, DEFAULT_ADMIN } from '../../tests/e2e/helpers/auth';
import { resetPosState, testQuery } from '../../tests/e2e/helpers/db';

/**
 * RMO 24-2023 Annex B items 4, 5 and 6: one sales invoice per discount type,
 * a post void and a merchandise credit against two more invoices, then the
 * X-reading and Z-reading of the SAME shift/day, so the readings' SI, void and
 * return series and their discount summary are built from exactly these.
 *
 * Needs the test build on http://localhost:3100 (see docs/manual/README.md).
 * Run: npx tsx scripts/manual/capture-bir-discount-samples.ts
 */

const BASE_URL = 'http://localhost:3100';
const OUT = path.join(__dirname, '..', '..', 'docs', 'bir-accreditation', 'discount-samples');
const cashier = TEST_USERS.cashier;
const [coffee, water, noodles] = TEST_PRODUCTS;

type Sale = { slug: string; label?: string; type?: string; value?: string; id?: string; holder?: string };
const SALES: Sale[] = [
  { slug: '01-regular-discount', label: 'Percentage (%)', type: 'percent', value: '5' },
  { slug: '02-senior-citizen', label: 'Senior Citizen', type: 'senior', id: 'OSCA-2026-00123', holder: 'Juan Dela Cruz' },
  { slug: '03-pwd', label: 'PWD Discount', type: 'pwd', id: 'PWD-0722-0004567', holder: 'Maria Santos' },
  { slug: '04-naac', label: 'NAAC Discount', type: 'naac', id: 'PSC-NA-2026-0089', holder: 'Pedro Reyes' },
  { slug: '05-solo-parent', label: 'Solo Parent Discount', type: 'solo_parent', id: 'SP-2026-001234', holder: 'Ana Villanueva' },
  // Item 5: two plain sales, one later post-voided, one partly credited back.
  { slug: '06-sale-to-be-voided' },
  { slug: '07-sale-with-merchandise-credit' },
];
const VOIDED_SI = '000006';
const CREDITED_SI = '000007';

async function shot(page: Page, target: Locator, slug: string) {
  // A tall viewport, so a long receipt is not clipped by its scroll container.
  await page.setViewportSize({ width: 1440, height: 4000 });
  await page.waitForTimeout(400);
  await target.screenshot({ path: path.join(OUT, `${slug}.png`) });
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log(`  ✓ ${slug}.png`);
}

async function debug(page: Page, name: string) {
  await page.screenshot({ path: path.join(OUT, `_debug-${name}.png`), fullPage: true });
}

/** Scan until the cart shows `expectQty` lines' worth — the product list loads after the shift opens. */
async function scan(page: Page, barcode: string, name: string) {
  const box = page.getByPlaceholder(/scan barcode or enter product sku/i);
  const cartText = async () => (await page.locator('body').innerText()).split(name).length;
  const before = await cartText();
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await box.fill(barcode);
    await box.press('Enter');
    const ok = await page
      .waitForFunction(
        ([n, b]) => document.body.innerText.split(n as string).length > (b as number),
        [name, before] as const,
        { timeout: 2_000 },
      )
      .then(() => true)
      .catch(() => false);
    if (ok) break;
  }
  await page.waitForTimeout(400);
}

async function ringUp(page: Page, sale: Sale) {
  await scan(page, coffee.barcode, coffee.name);
  await scan(page, water.barcode, water.name);
  await scan(page, noodles.barcode, noodles.name);

  if (sale.label) {
    await page.keyboard.press('F3');
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: /^all items$/i }).click();
    await sheet.getByRole('combobox').click();
    await page.getByRole('option', { name: new RegExp(sale.label.replace(/[()%]/g, '.'), 'i') }).click();
    if (sale.value) {
      await sheet.locator('input[type="number"]').fill(sale.value);
    }
    if (sale.id) {
      await sheet.locator('#discount-id-number').fill(sale.id);
      await sheet.locator('#discount-holder-name').fill(sale.holder!);
    }
    await sheet.getByRole('button', { name: /apply discount/i }).click();
    await page.waitForTimeout(500);
  }

  const box = page.getByPlaceholder(/scan barcode or enter product sku/i);
  await box.click();
  await box.press('Enter');
  await page.getByText(/tender payment/i).waitFor({ timeout: 10_000 });
  await page.getByRole('button', { name: /confirm payment/i }).click();
  await page.getByText(/saved successfully/i).waitFor({ timeout: 60_000 });

  await shot(page, page.locator('div.bg-white.shadow-md.h-fit').first(), sale.slug);
  await page.getByRole('button', { name: /no, skip/i }).click();
  const next = page.getByRole('button', { name: /^next$/i });
  if (await next.waitFor({ timeout: 5_000 }).then(() => true).catch(() => false)) await next.click();
  await page.getByText(/cart is empty/i).waitFor({ timeout: 15_000 });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  if (process.argv.includes('--z-only')) {
    const b = await chromium.launch();
    const p = await b.newPage({ baseURL: BASE_URL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    try { await shootSavedZ(p); } catch (e) { await debug(p, 'failure'); throw e; } finally { await b.close(); }
    process.exit(0);
  }

  await resetPosState();
  await testQuery('DELETE FROM z_readings');
  await testQuery('DELETE FROM x_readings');
  await testQuery('UPDATE pos_terminals SET business_date_locked_at = NULL');
  await testQuery('UPDATE pos_settings SET enable_browser_pos = 1');
  // One identity on every document: obviously-sample values, the same in POS
  // Setup and on the terminal (receipts fall back to the former, readings do not).
  const ID = { min: '26121500000001', sn: 'VDX-T1-0001', accr: 'SAMPLE-ACCR-0001', ptu: 'SAMPLE-PTU-0001' };
  await testQuery(
    `UPDATE pos_settings SET business_name = 'Vendix Test Store', address = 'Tagum, Davao del Norte',
       tin = '123-456-789-00000', vat_registration = 'VAT', min_number = ?, serial_number = ?,
       bir_accreditation_number = ?, bir_permit_number = ?`,
    [ID.min, ID.sn, ID.accr, ID.ptu],
  );
  await testQuery(
    `UPDATE pos_terminals SET min_number = ?, serial_number = ?, accreditation_no = ?, permit_no = ? WHERE id = ?`,
    [ID.min, ID.sn, ID.accr, ID.ptu, TEST_TERMINAL.id],
  );

  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL: BASE_URL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.addInitScript((id) => localStorage.setItem('pos_terminal_id', id), TEST_TERMINAL.id);
  page.setDefaultTimeout(30_000);
  try {
    await page.goto('/pos');
    await page.getByRole('heading', { name: /cashier login/i }).waitFor({ timeout: 120_000 });
    await page.getByLabel('Username').fill(cashier.username);
    await page.getByLabel('Password').fill(cashier.password);
    await page.getByRole('button', { name: /login to pos/i }).click();
    await page.getByRole('heading', { name: /start new shift/i }).waitFor();
    await page.getByRole('button', { name: /start shift/i }).click();
    await page.getByPlaceholder(/scan barcode or enter product sku/i).waitFor();

    for (const sale of SALES) {
      console.log(`Sale: ${sale.slug}`);
      await ringUp(page, sale);
    }

    console.log(`Post void: SI ${VOIDED_SI}`);
    await postVoid(page, VOIDED_SI, 'Customer cancelled the purchase');
    console.log(`Merchandise credit: SI ${CREDITED_SI}`);
    await merchandiseCredit(page, CREDITED_SI);

    // End the shift, then file the X-reading and the Z-reading from the picker.
    await page.getByRole('button', { name: /cash count/i }).click();
    // Count exactly what the drawer should hold, so the readings show no shortage.
    await page.getByRole('tab', { name: /exact amount/i }).click();
    const settlement = await page.getByRole('dialog').innerText();
    const expected = /EXPECTED TRANSFER\s*₱?\s*([\d,]+\.\d{2})/i.exec(settlement)?.[1]?.replace(/,/g, '');
    if (!expected) throw new Error('could not read the expected transfer from the End Shift dialog');
    await page.locator('#end-shift-exact-amount').fill(expected);
    await page.getByRole('button', { name: /confirm and end shift/i }).click();
    await page.getByRole('heading', { name: /shift ended successfully/i }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1_000);

    // X-reading of the shift that rang up the five invoices.
    await page.getByRole('button', { name: /^x-reading$/i }).click();
    await maybeAuth(page);
    await page.getByText(/x-reading report/i).last().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_500);
    await shot(page, page.locator('div.bg-white.shadow-lg.h-fit').last(), '10-x-reading');

    // Z-reading of the day: Finalize saves it, then the saved reading is shown.
    await seedSession(page, DEFAULT_ADMIN);
    await page.goto('/pos/z-reading');
    await maybeAuth(page);
    await page.getByRole('button', { name: /^finalize$/i }).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(2_000);
    // The reading as generated, before it is filed (a filed one reprints as REPRINT).
    await shot(page, page.locator('div.bg-white.shadow-lg.h-fit').last(), '11-z-reading');
    await page.getByRole('button', { name: /^finalize$/i }).click();
    await page.getByRole('button', { name: /no, save only/i }).click();
    await page.getByRole('heading', { name: /cashier login/i }).waitFor({ timeout: 60_000 });
    // And the filed copy from Sales > Z-Reading, to show it reprints the same figures.
    await shootSavedZ(page, '12-z-reading-filed-reprint');

    // The void and credit slips have no on-screen preview: they go straight to
    // the printer. The e-journal holds the exact printed text of each, decoded
    // from the printer's own bytes, so render those.
    await shootSlipsFromEJournal(page);
  } catch (err) {
    await debug(page, 'failure');
    throw err;
  } finally {
    await browser.close();
  }
  process.exit(0);
})();

async function maybeAuth(page: Page) {
  const heading = page.getByRole('heading', { name: /admin authentication required|authorization/i }).first();
  if (await heading.waitFor({ timeout: 5_000 }).then(() => true).catch(() => false)) {
    await page.getByLabel('Username').last().fill(TEST_USERS.admin.username);
    await page.getByLabel('Password').last().fill(TEST_USERS.admin.password);
    await page.getByRole('button', { name: /authenticate|authorize|confirm/i }).last().click();
    await heading.waitFor({ state: 'hidden', timeout: 15_000 });
  }
}

/** Post Void (Ctrl+6): pick the sale by SI, give the reason, void. */
async function postVoid(page: Page, si: string, reason: string) {
  await page.getByRole('button', { name: /post void/i }).click();
  await maybeAuth(page);
  const sheet = page.getByRole('dialog').filter({ hasText: /void transaction/i });
  await sheet.getByRole('button', { name: new RegExp(si) }).first().click({ timeout: 30_000 });
  await page.locator('#void-reason').fill(reason);
  await page.getByRole('button', { name: /^void transaction$/i }).click();
  await page.locator('#void-reason').waitFor({ state: 'detached', timeout: 30_000 });
  await page.waitForTimeout(1_000);
}

/** Merch Credit (Ctrl+7): pick the sale by SI and credit back its first item. */
async function merchandiseCredit(page: Page, si: string) {
  await page.getByRole('button', { name: /merch credit/i }).click();
  await maybeAuth(page);
  const sheet = page.getByRole('dialog').filter({ hasText: /merchandise credit/i });
  await sheet.getByRole('button', { name: new RegExp(si) }).first().click({ timeout: 30_000 });
  // The first checkbox selects all; the second is the first item.
  await page.getByRole('dialog').getByRole('checkbox').nth(1).click();
  await page.getByRole('button', { name: /issue credit \(1\)/i }).click();
  await page.getByText(/return successful/i).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: /^close$/i }).last().click();
  await page.waitForTimeout(1_000);
}

/** Render one e-journal document as a strip of receipt paper and screenshot it. */
async function shootText(page: Page, text: string, slug: string) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:#fff">
    <pre id="paper" style="display:inline-block;margin:0;padding:16px 14px;background:#fff;color:#000;
      font:14px/1.35 'Courier New',monospace;white-space:pre">${esc}</pre></body></html>`);
  await shot(page, page.locator('#paper'), slug);
}

async function shootSlipsFromEJournal(page: Page) {
  const [{ today }] = (await testQuery("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today")) as any[];
  const res = await page.request.post('/api/sales/ejournal/save', { data: { date: today, terminalId: TEST_TERMINAL.id } });
  const body = await res.json();
  if (!body.success) throw new Error(`e-journal save failed: ${body.error}`);
  const read = (name: string) => {
    const file = (body.files as string[]).find((f) => path.basename(f).startsWith(`${name}_`));
    if (!file) throw new Error(`no ${name} file in the e-journal`);
    // Drop the file's section title; with one document per file the rest is the slip.
    return fs.readFileSync(file, 'utf8').replace(/^[A-Z ]+\r?\n\r?\n/, '').trimEnd();
  };
  await shootText(page, read('voided'), '08-post-void-slip');
  await shootText(page, read('merchandise-credits'), '09-merchandise-credit-slip');
}

async function shootSavedZ(page: Page, slug = '11-z-reading') {
  await seedSession(page, DEFAULT_ADMIN);
  await page.goto('/sales/z-reading');
  await page.locator('button[title="View"]').first().click({ timeout: 60_000 });
  await page.locator('.printable-area').first().waitFor();
  await page.waitForTimeout(2_000);
  await shot(page, page.locator('.printable-area').first(), slug);
}
