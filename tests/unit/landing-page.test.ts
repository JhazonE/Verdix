import assert from 'node:assert/strict';
import { firstAccessibleHref } from '../../lib/landing-page';

const only = (...granted: string[]) => (p?: string) => !p || granted.includes(p);

const sections = [
  // already permission-filtered by the caller, so no permission here
  { items: [] as { href: string }[] },
  { permission: 'manage_inventory', items: [{ href: '/inventory' }] },
  { permission: 'view_sales', items: [{ href: '/sales/orders' }, { href: '/sales/invoices' }] },
  { items: [{ href: '/reports' }] },
];

assert.equal(
  firstAccessibleHref(sections, only('view_sales')),
  '/sales/orders',
  'skips sections the user lacks permission for',
);

assert.equal(
  firstAccessibleHref(sections, only('manage_inventory', 'view_sales')),
  '/inventory',
  'follows sidebar order',
);

assert.equal(
  firstAccessibleHref(
    [{ permission: 'manage_inventory', items: [] }, { items: [{ href: '/reports' }] }],
    only('manage_inventory'),
  ),
  '/reports',
  'a section with every page disabled is skipped',
);

assert.equal(
  firstAccessibleHref([{ permission: 'view_sales', items: [{ href: '/sales/orders' }] }], only()),
  null,
  'nothing accessible resolves to null',
);

console.log('✓ landing-page tests passed');
