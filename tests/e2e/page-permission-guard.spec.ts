import { test, expect } from '@playwright/test';
import { seedSession, type SessionUser } from './helpers/auth';

/**
 * Ang sidebar motago ra sa link. Kini nga specs nagsiguro nga ang page mismo
 * dili maablihan (typed URL, redirect) kung wala ang permission.
 */
const userWith = (permissions: string[]): SessionUser => ({
  uid: 'test-limited-uid',
  username: 'test.limited',
  userType: 'Stockman',
  roleId: null,
  displayName: 'Limited User',
  photoURL: null,
  permissions,
});

test.describe('page permission guard', () => {
  test('a user without view_dashboard is moved to their first allowed page', async ({ page }) => {
    await seedSession(page, userWith(['manage_products']));

    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });

    await expect(page).toHaveURL(/\/products/, { timeout: 40_000 });
  });

  test('a typed URL for a page without permission is moved away', async ({ page }) => {
    await seedSession(page, userWith(['manage_products']));

    await page.goto('/user-management', { waitUntil: 'domcontentloaded' });

    await expect(page).toHaveURL(/\/products/, { timeout: 40_000 });
  });

  test('a user with no back-office page sees the notice and can log out', async ({ page }) => {
    await seedSession(page, userWith([]));

    await page.goto('/settings', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'No Page Access' })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole('button', { name: 'Log out' }).first()).toBeVisible();
  });
});
