import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { registerAndLogin } from './helpers.js';

/** Register, add a key, and return a function that posts to the API as that user. */
async function setUp(page: Page, request: APIRequestContext) {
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
  const secretKey = generateSecretKey();
  const key = await post('/connections/nsec-keys', {
    nsecHex: Buffer.from(secretKey).toString('hex'),
    publicKey: getPublicKey(secretKey),
    label: 'Test key',
  });
  return { key, post };
}

test('should show the permissions a nostrconnect:// link asks for and grant only the confirmed ones', async ({
  page,
  request,
}) => {
  const { key } = await setUp(page, request);
  const uri = `nostrconnect://${getPublicKey(generateSecretKey())}?relay=wss://relay.invalid&secret=s&name=Greedy&perms=sign_event,nip44_decrypt`;
  await page.goto(`/connections?import=${encodeURIComponent(uri)}`);

  const picked = page.getByTestId('picked-permission');
  await expect(picked).toHaveText([/sign_event \(all kinds\)/, /nip44_decrypt/], {
    timeout: 10000,
  });
  await picked.filter({ hasText: 'nip44_decrypt' }).getByRole('button').click();
  await expect(picked).toHaveCount(1);

  await page.getByRole('combobox').first().selectOption(key.id);
  const created = page.waitForResponse(
    (res) => res.url().endsWith('/api/connections') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Create Connection' }).click();
  const { permissions } = await (await created).json();
  expect(permissions).toEqual([
    expect.objectContaining({ method: 'sign_event', kind: null, allowed: true }),
  ]);
});

test('should approve only the permission requests that are on screen', async ({
  page,
  request,
}) => {
  const { key, post } = await setUp(page, request);
  const connection = await post('/connections', {
    nsecKeyId: key.id,
    clientPubkey: getPublicKey(generateSecretKey()),
    perms: 'nip04_encrypt,nip44_encrypt',
  });

  // Show one of the two requests, as if the app sent the other after the page was loaded.
  const url = `**/api/connections/${connection.id}`;
  await page.route(url, async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    json.permissions = json.permissions.filter(
      (p: { method: string }) => p.method !== 'nip44_encrypt',
    );
    await route.fulfill({ response: res, json });
  });
  await page.goto(`/connections/${connection.id}`);
  await expect(page.getByText('1 permission request awaiting approval')).toBeVisible({
    timeout: 10000,
  });
  await page.unroute(url);
  await page.getByRole('button', { name: 'Approve all' }).click();

  // The other request is still waiting.
  const pending = page.getByText('1 permission request awaiting approval').locator('../..');
  await expect(pending.getByText('nip44_encrypt')).toBeVisible();
  await expect(pending.getByText('nip04_encrypt')).toHaveCount(0);
});
