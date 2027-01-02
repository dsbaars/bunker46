import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { clearAuthStorage, DEFAULT_PASSWORD, registerAndLogin } from './helpers.js';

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

test('should keep the chosen permissions when the URI changes, until the form is closed', async ({
  page,
}) => {
  await registerAndLogin(page);
  await page.goto('/connections');
  const uri = (perms: string) => `nostrconnect://${'a'.repeat(64)}?secret=s&perms=${perms}`;
  const uriInput = page.getByPlaceholder('nostrconnect://...');
  const picked = page.getByTestId('picked-permission');
  const openForm = () => page.getByRole('button', { name: 'Use Nostrconnect URI' }).click();
  await openForm();

  // Without a choice of the operator, the selection follows the URI.
  await uriInput.fill(uri('nip04_decrypt'));
  await expect(picked).toHaveText([/nip04_decrypt/]);
  await uriInput.fill(uri('sign_event:1,nip44_decrypt'));
  await expect(picked).toHaveText([/sign_event:1/, /nip44_decrypt/]);

  // A removed permission does not come back, also when the field was empty in between.
  await picked.filter({ hasText: 'nip44_decrypt' }).getByRole('button').click();
  await uriInput.fill('');
  await uriInput.fill(uri('sign_event:1,nip44_decrypt,nip44_encrypt'));
  await expect(
    page.getByText('The app asks for sign_event:1, nip44_decrypt, nip44_encrypt.'),
  ).toBeVisible();
  await expect(picked).toHaveText([/sign_event:1/]);

  // The next connection starts with what its app asks for.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await openForm();
  await uriInput.fill(uri('nip44_decrypt'));
  await expect(picked).toHaveText([/nip44_decrypt/]);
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

test('should not change permissions again while a change is being saved', async ({
  page,
  request,
}) => {
  const { key, post } = await setUp(page, request);
  const connection = await post('/connections', {
    nsecKeyId: key.id,
    clientPubkey: getPublicKey(generateSecretKey()),
    permissions: [],
  });
  await page.goto(`/connections/${connection.id}`);
  const toggle = (method: string) =>
    page.getByText(method, { exact: true }).locator('..').getByRole('button');
  await expect(toggle('nip44_encrypt')).toBeEnabled({ timeout: 10000 });

  // Hold the first save, to have time for a second click.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let saves = 0;
  await page.route(`**/api/connections/${connection.id}/permissions`, async (route) => {
    saves++;
    await released;
    await route.continue();
  });
  await toggle('nip44_encrypt').click();
  await expect(toggle('nip44_decrypt')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Grant all' })).toBeDisabled();
  // The field for a kind stays usable, but Enter does not save either.
  await page.getByRole('spinbutton').fill('7');
  await page.getByRole('spinbutton').press('Enter');
  release();

  // The next change builds on the saved one.
  await toggle('nip44_decrypt').click();
  const granted = page.getByTitle('Revoke', { exact: true }).locator('..');
  await expect(granted).toHaveText([/nip44_encrypt/, /nip44_decrypt/]);
  expect(saves).toBe(2);
});

test('should open the form for a nostrconnect:// link after signing in or registering', async ({
  page,
}) => {
  const { username, password } = await registerAndLogin(page);
  const uri = `nostrconnect://${'a'.repeat(64)}?relay=wss://relay.invalid&secret=s&perms=nip44_decrypt`;
  const link = `/connections?import=${encodeURIComponent(uri)}`;
  const uriInput = page.getByPlaceholder('nostrconnect://...');

  await clearAuthStorage(page);
  await page.goto(link);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByPlaceholder('Enter username').fill(username);
  await page.getByPlaceholder('Enter password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(uriInput).toHaveValue(uri);
  await expect(page).toHaveURL(/\/connections$/);

  await clearAuthStorage(page);
  await page.goto(link);
  await page.getByRole('link', { name: 'Register' }).click();
  await page.getByPlaceholder('Choose a username').fill(`${username}-2`);
  await page.getByPlaceholder('At least 8 characters').fill(DEFAULT_PASSWORD);
  await page.getByPlaceholder('Repeat password').fill(DEFAULT_PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await expect(uriInput).toHaveValue(uri);
});
