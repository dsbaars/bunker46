import { test, expect, type Page } from '@playwright/test';
import { registerAndLogin } from './helpers.js';

/** Let the server refuse the access token of the page, as it does after 15 minutes, until it is renewed. */
async function expireAccessToken(page: Page) {
  let expired = true;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (request.url().includes('/api/auth/refresh')) {
      const response = await route.fetch();
      expired = !response.ok();
      await route.fulfill({ response });
    } else if (expired && request.headers()['authorization']) {
      await route.fulfill({ status: 401, json: { statusCode: 401, message: 'Unauthorized' } });
    } else {
      await route.continue();
    }
  });
}

test('an expired access token is renewed without the user noticing', async ({ page }) => {
  await registerAndLogin(page);
  await expireAccessToken(page);
  const refreshed = page.waitForResponse('**/api/auth/refresh');
  await page.getByRole('link', { name: 'Security' }).click();
  expect((await refreshed).status()).toBe(200);
  await expect(page.getByText('This device')).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/security/);
});

test('tabs of one browser can renew at the same moment', async ({ page, context }) => {
  await registerAndLogin(page);
  const tabs = await Promise.all(Array.from({ length: 5 }, () => context.newPage()));
  // Opening a page renews the session with the cookie that all tabs share.
  await Promise.all(tabs.map((tab) => tab.goto('/settings/security')));
  for (const tab of tabs) await expect(tab.getByText('This device')).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/dashboard/);
});

test('after the end of the session the login returns to the same page', async ({ page }) => {
  const { username, password } = await registerAndLogin(page);
  await page.goto('/settings/profile');
  // Shown after the page has restored the session, which sets the cookie again.
  await expect(page.getByRole('link', { name: 'Security' })).toBeVisible();
  await page.context().clearCookies();
  await expireAccessToken(page);
  await page.getByRole('link', { name: 'Security' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText('Your session has expired. Please sign in again.')).toBeVisible();
  await page.unroute('**/api/**');

  await page.getByPlaceholder('Enter username').fill(username);
  await page.getByPlaceholder('Enter password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/security/);
});
