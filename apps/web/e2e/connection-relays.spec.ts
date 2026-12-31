import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { registerAndLogin } from './helpers.js';

test('should edit the relays of a connection', async ({ page, request }) => {
  const { username, password } = await registerAndLogin(page);
  const login = await request.post('/api/auth/login', { data: { username, password } });
  const { accessToken } = await login.json();
  const post = async (path: string, data: object) => {
    const res = await request.post(`/api${path}`, {
      data,
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(res.ok()).toBe(true);
    return res.json();
  };
  // Any hex will do as key material: this test signs nothing.
  const hex = () => randomBytes(32).toString('hex');
  const key = await post('/connections/nsec-keys', { nsecHex: hex(), publicKey: hex() });
  const connection = await post('/connections', {
    nsecKeyId: key.id,
    clientPubkey: hex(),
    name: 'Relay test',
    relays: ['wss://old.invalid', 'wss://kept.invalid'],
  });

  await page.goto(`/connections/${connection.id}`);
  const row = (relay: string) => page.getByTestId('relay-row').filter({ hasText: relay });
  const save = page.getByRole('button', { name: 'Save Relays' });
  await expect(row('wss://old.invalid')).toBeVisible({ timeout: 10000 });
  await expect(save).toBeDisabled();

  await row('wss://old.invalid').getByRole('button', { name: 'Remove' }).click();
  await save.click();
  await expect(page.getByRole('button', { name: 'Saved!' })).toBeVisible();
  await page.reload();
  await expect(row('wss://kept.invalid')).toBeVisible({ timeout: 10000 });
  await expect(row('wss://old.invalid')).toHaveCount(0);

  await page.getByRole('button', { name: 'Use only my own relays' }).click();
  await save.click();
  await expect(page.getByRole('button', { name: 'Saved!' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Using only your own relays.')).toBeVisible({ timeout: 10000 });
});
