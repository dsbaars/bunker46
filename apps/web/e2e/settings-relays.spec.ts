import { test as testWithAuth } from './fixtures/auth.js';
import { expect } from '@playwright/test';

testWithAuth.describe('Settings Relays', () => {
  testWithAuth(
    'should show relay configuration with list or empty state',
    async ({ loggedInPage: page }) => {
      await page.goto('/settings/relays');
      await expect(page.getByRole('heading', { name: 'Relay Configuration' })).toBeVisible({
        timeout: 5000,
      });
      await expect(page.getByRole('heading', { name: 'Active Relays' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Save Relays' })).toBeVisible({
        timeout: 10000,
      });
    },
  );

  testWithAuth('should add and remove a relay', async ({ loggedInPage: page }) => {
    await page.goto('/settings/relays');
    await expect(page.getByRole('heading', { name: 'Active Relays' })).toBeVisible({
      timeout: 10000,
    });
    const testRelay = 'wss://e2e-test.relay.example.com';
    await page.getByPlaceholder('wss://relay.example.com').fill(testRelay);
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByText(testRelay)).toBeVisible();
    // Remove the relay we added (scope to the Active Relays row to avoid matching parent divs)
    await page
      .locator('div.flex.items-center.justify-between')
      .filter({ hasText: testRelay })
      .getByRole('button', { name: 'Remove' })
      .click();
    await expect(page.getByText(testRelay)).not.toBeVisible();
  });

  testWithAuth(
    'should show validation error for invalid relay URL',
    async ({ loggedInPage: page }) => {
      await page.goto('/settings/relays');
      await expect(page.getByRole('heading', { name: 'Active Relays' })).toBeVisible({
        timeout: 10000,
      });
      await page.getByPlaceholder('wss://relay.example.com').fill('invalid-url');
      await page.getByRole('button', { name: 'Add' }).click();
      await expect(page.getByText(/must start with wss:\/\/ or ws:\/\//)).toBeVisible();
    },
  );

  testWithAuth('should remember the shared connections setting', async ({ loggedInPage: page }) => {
    const sharing = page.getByRole('checkbox', { name: /Share relay connections between keys/ });
    await page.goto('/settings/relays');
    await expect(sharing).toBeChecked({ timeout: 10000 });

    await sharing.uncheck();
    await expect(page.getByText('Saved!')).toBeVisible();
    await page.reload();
    await expect(sharing).not.toBeChecked({ timeout: 10000 });

    await sharing.check();
    await expect(page.getByText('Saved!')).toBeVisible();
  });

  testWithAuth(
    'should test a relay and show that it is offline',
    async ({ loggedInPage: page }) => {
      await page.goto('/settings/relays');
      // `.invalid` never resolves (RFC 2606), so this needs no network.
      await page.getByPlaceholder('wss://relay.example.com').fill('wss://relay.invalid');
      await page.getByRole('button', { name: 'Add' }).click();
      const row = page.getByTestId('relay-row').filter({ hasText: 'wss://relay.invalid' });
      await expect(row.getByText('Offline')).toBeVisible({ timeout: 10000 });
      await expect(row.getByText('Last seen online: never')).toBeVisible();
      await expect(row.getByText('connection failed')).toBeVisible();
    },
  );
});
