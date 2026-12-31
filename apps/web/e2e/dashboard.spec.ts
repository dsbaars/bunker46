import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { test as testWithAuth } from './fixtures/auth.js';

const statsFixture = fs.readFileSync(
  new URL('./fixtures/dashboard-stats-api.json', import.meta.url),
  'utf-8',
);

test.describe('Dashboard', () => {
  test('should redirect to login when unauthenticated', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });

  testWithAuth(
    'should show dashboard with stats or empty state when authenticated',
    async ({ loggedInPage: page }) => {
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
      // Wait for load: either stat cards (Active Sessions) or error message
      await expect(
        page.getByText('Active Sessions').or(page.getByText('Failed to load dashboard statistics')),
      ).toBeVisible({ timeout: 15000 });
    },
  );

  testWithAuth(
    'should show the charts and the activity of a custom period',
    async ({ loggedInPage: page }) => {
      // The last 6 weeks, so that the previous month can always be chosen.
      const stats = {
        ...JSON.parse(statsFixture),
        oldestActionAt: new Date(Date.now() - 42 * 24 * 60 * 60 * 1000).toISOString(),
      };
      await page.route('**/api/dashboard/stats**', (route) => route.fulfill({ json: stats }));
      await page.reload();

      const period = page.getByRole('group', { name: 'Period' });
      await period.getByRole('button', { name: 'Custom' }).click();
      const days = page.locator(
        '[data-reka-calendar-cell-trigger]:not([data-disabled]):not([data-outside-view])',
      );
      await page.getByRole('button', { name: /previous/i }).click();
      await days.first().click();
      await days.last().click();

      const custom = (path: string) =>
        page.waitForResponse((r) => r.url().includes(path) && r.url().includes('range=custom'));
      const [statsResponse, activityResponse] = await Promise.all([
        custom('/api/dashboard/stats'),
        custom('/api/dashboard/activity'),
        page.getByRole('button', { name: 'Apply' }).click(),
      ]);
      const dates = (url: string) => {
        const params = new URL(url).searchParams;
        return [params.get('from'), params.get('to')];
      };
      expect(dates(statsResponse.url())[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(dates(activityResponse.url())).toEqual(dates(statsResponse.url()));
      // This one comes from the server.
      expect(activityResponse.status()).toBe(200);
      await expect(page.getByText('No activity in this period')).toBeVisible();

      await period.getByRole('button', { name: '30d' }).click();
      await expect(period.getByRole('button', { name: 'Custom' })).toBeVisible();
    },
  );
});
