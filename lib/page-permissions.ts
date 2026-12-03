/**
 * Which permission opens which page. The sidebar only hides links; this is what
 * stops a typed URL, a redirect or an in-page link from opening the page.
 *
 * A page opens if the user holds ANY of the listed permissions. The longest
 * matching prefix wins, so sub-pages inherit their section unless listed.
 * Client-side only: the API routes are not protected by this.
 */
const PAGE_RULES: Record<string, string[]> = {
  '/dashboard': ['view_dashboard'],
  '/products': ['manage_products'],
  '/inventory': ['manage_inventory'],
  // The POS sales reports under /sales are linked from the Reports page.
  '/sales': ['view_sales', 'view_reports'],
  '/sales/orders': ['view_sales'],
  '/sales/invoices': ['view_sales'],
  '/customer': ['manage_customers'],
  '/suppliers': ['manage_suppliers'],
  '/purchases': ['manage_purchases'],
  '/approvals': ['view_approvals'],
  '/approvals/settings': ['manage_approval_settings'],
  '/reports': ['view_reports'],
  '/user-management': ['manage_users'],
  '/settings': ['manage_settings'],
  '/developer': ['manage_settings'],
  '/pos/x-reading': ['access_pos', 'view_reports'],
  '/pos/z-reading': ['access_pos', 'view_reports'],
};

/**
 * Fullscreen screens with their own access rules: POS has a separate cashier
 * login, and the price checker is an unattended kiosk.
 */
export const UNGUARDED_PAGES = ['/pos', '/pos/customer-display', '/price-check'];

function ruleFor(pathname: string): string[] | undefined {
  const segments = pathname.split('/');
  while (segments.length > 1) {
    const rule = PAGE_RULES[segments.join('/')];
    if (rule) return rule;
    segments.pop();
  }
  return undefined;
}

export function hasPageRule(pathname: string): boolean {
  return !!ruleFor(pathname);
}

export function canViewPage(
  pathname: string,
  hasPermission: (permission?: string) => boolean,
): boolean {
  const rule = ruleFor(pathname);
  return !rule || rule.some(permission => hasPermission(permission));
}
