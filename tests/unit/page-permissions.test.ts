import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { canViewPage, hasPageRule, UNGUARDED_PAGES } from '../../lib/page-permissions';
import {
  navItems, otherNavItems, inventoryNavItems, salesNavItems,
  customerNavItems, suppliersNavItems, purchasesNavItems,
} from '../../app/(app)/layout-nav-config';

const only = (...granted: string[]) => (p?: string) => !p || granted.includes(p);
const can = (path: string, ...granted: string[]) => canViewPage(path, only(...granted));

// ─── every sidebar link opens with exactly the permission that shows it ───
const sections = [
  ...[...navItems, ...otherNavItems].map(i => [i.permission, i.href] as const),
  ...inventoryNavItems.map(i => ['manage_inventory', i.href] as const),
  ...salesNavItems.map(i => ['view_sales', i.href] as const),
  ...customerNavItems.map(i => ['manage_customers', i.href] as const),
  ...suppliersNavItems.map(i => ['manage_suppliers', i.href] as const),
  ...purchasesNavItems.map(i => ['manage_purchases', i.href] as const),
];
for (const [permission, href] of sections) {
  assert.equal(can(href, permission), true, `${href} must open with ${permission}`);
  assert.equal(can(href), false, `${href} must be closed without ${permission}`);
}

// ─── sub-pages inherit their section ──────────────────────────────────────
assert.equal(can('/inventory/stock-counts/abc-123', 'manage_inventory'), true);
assert.equal(can('/inventory/stock-counts/abc-123', 'manage_products'), false);
assert.equal(can('/purchases/bad-orders/new'), false);
assert.equal(can('/settings/pos-terminals'), false);
assert.equal(can('/reports/sales/summary', 'view_reports'), true);
assert.equal(can('/developer/api', 'manage_users'), false);
assert.equal(can('/developer/api', 'manage_settings'), true);

// ─── the more specific rule wins ──────────────────────────────────────────
assert.equal(can('/approvals/settings', 'view_approvals'), false);
assert.equal(can('/approvals/settings', 'manage_approval_settings'), true);

// ─── POS sales reports are linked from the Reports page ───────────────────
for (const path of ['/sales', '/sales/details', '/sales/z-reading', '/sales/voids']) {
  assert.equal(can(path, 'view_reports'), true, `${path} opens from Reports`);
  assert.equal(can(path, 'view_sales'), true, `${path} opens with view_sales`);
  assert.equal(can(path), false, `${path} is closed otherwise`);
}
assert.equal(can('/sales/orders', 'view_reports'), false);
assert.equal(can('/sales/invoices/new', 'view_reports'), false);

// ─── a prefix only matches whole path segments ────────────────────────────
assert.equal(hasPageRule('/salesman'), false);

// ─── no page may be added without deciding who can open it ────────────────
function routes(dir: string, base = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return routes(join(dir, entry.name), `${base}/${entry.name}`);
    return entry.name === 'page.tsx' ? [base] : [];
  });
}
const undecided = routes(join(process.cwd(), 'app', '(app)'))
  .filter(route => !hasPageRule(route) && !UNGUARDED_PAGES.includes(route));
assert.deepEqual(undecided, [], 'every page needs a rule in lib/page-permissions.ts');

console.log('✓ page-permissions tests passed');
