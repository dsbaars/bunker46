import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_PASSWORD, clearAuthStorage, registerAndLogin, totpCode } from './helpers.js';

async function confirmPassword(page: Page, password: string) {
  const dialog = page.getByRole('alertdialog');
  await dialog.getByLabel('Current Password').fill(password);
  await dialog.getByRole('button', { name: 'Continue' }).click();
}

async function enterPassword(page: Page, username: string) {
  await page.goto('/login');
  await page.getByPlaceholder('Enter username').fill(username);
  await page.getByPlaceholder('Enter password').fill(DEFAULT_PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}

/** The codes in the dialog, which is closed afterwards. */
async function saveRecoveryCodes(page: Page) {
  const items = page.getByTestId('recovery-codes').getByRole('listitem');
  await expect(items).toHaveCount(10);
  const codes = await items.allTextContents();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'I have saved these codes' }).click();
  await expect(page.getByTestId('recovery-codes')).toBeHidden();
  return codes;
}

test('two-factor authentication: turn on, sign in with a recovery code, turn off', async ({
  page,
}) => {
  const { username } = await registerAndLogin(page);
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Set Up TOTP' }).click();
  const secret = (await page.getByText(/^[A-Z2-7]{16,}$/).textContent())!.trim();

  const enable = async (password: string) => {
    await page.getByPlaceholder('Enter 6-digit code').fill(totpCode(secret));
    await page.locator('#totp-password').fill(password);
    await page.getByRole('button', { name: 'Verify' }).click();
  };
  await enable('WrongPassword1!');
  await expect(page.getByText('Current password is incorrect')).toBeVisible();
  await enable(DEFAULT_PASSWORD);

  const codes = await saveRecoveryCodes(page);
  await expect(page.getByText('10 recovery codes left.')).toBeVisible();
  // All sessions ended, but this browser got a new one.
  await page.reload();
  await expect(page.getByText('10 recovery codes left.')).toBeVisible();

  await clearAuthStorage(page);
  await enterPassword(page, username);
  await page.getByPlaceholder('000000').fill(totpCode(secret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  const recover = async (code: string) => {
    await clearAuthStorage(page);
    await enterPassword(page, username);
    await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
    await page.getByLabel('Recovery code').fill(code);
    await page.getByRole('button', { name: 'Verify' }).click();
  };
  await recover(codes[0]!.toLowerCase());
  await expect(page).toHaveURL(/\/dashboard/);
  await recover(codes[0]!);
  await expect(page.getByText('Invalid or already used recovery code')).toBeVisible();
  await recover(codes[1]!);
  await expect(page).toHaveURL(/\/dashboard/);

  await page.goto('/settings/security');
  await expect(page.getByText('8 recovery codes left.')).toBeVisible();
  await page.getByRole('button', { name: 'Create new codes' }).click();
  await confirmPassword(page, DEFAULT_PASSWORD);
  expect(await saveRecoveryCodes(page)).not.toContain(codes[2]);

  await page.getByRole('button', { name: 'Disable TOTP' }).click();
  await confirmPassword(page, 'WrongPassword1!');
  await expect(page.getByText('Current password is incorrect')).toBeVisible();
  await confirmPassword(page, DEFAULT_PASSWORD);
  await expect(page.getByText('Two-factor authentication has been disabled.')).toBeVisible();
});

test('passkey: add, sign in without a username, and remove', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await registerAndLogin(page);
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Register Passkey' }).click();
  await confirmPassword(page, DEFAULT_PASSWORD);
  await expect(page.getByText('Passkey registered successfully!')).toBeVisible();

  await clearAuthStorage(page);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in with Passkey' }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Remove' }).click();
  await confirmPassword(page, DEFAULT_PASSWORD);
  await expect(page.getByRole('button', { name: 'Remove' })).toBeHidden();

  // The device still has the passkey, but the server does not.
  await clearAuthStorage(page);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in with Passkey' }).click();
  await expect(page.getByText('Could not sign in with this passkey')).toBeVisible();
});
