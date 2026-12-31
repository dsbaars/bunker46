import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_PASSWORD } from './helpers.js';

const uniqueUser = () => `e2e-i18n-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
const languagePicker = (page: Page, label: string) => page.getByRole('combobox', { name: label });

async function registerInDutch(page: Page): Promise<string> {
  const username = uniqueUser();
  await page.goto('/register');
  await page.getByPlaceholder('Kies een gebruikersnaam').fill(username);
  await page.getByPlaceholder('Minimaal 8 tekens').fill(DEFAULT_PASSWORD);
  await page.getByPlaceholder('Herhaal het wachtwoord').fill(DEFAULT_PASSWORD);
  await page.getByRole('button', { name: 'Account aanmaken' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 15000 });
  return username;
}

test.describe('in a Dutch browser', () => {
  test.use({ locale: 'nl-NL' });

  test('starts in Dutch and only loads that language', async ({ page }) => {
    const locales: string[] = [];
    page.on('request', (request) => {
      const match = /\/assets\/(nl|de|fr|es)-[^/]+\.js/.exec(request.url());
      if (match) locales.push(match[1]!);
    });
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Welkom bij Bunker46' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    expect(new Set(locales)).toEqual(new Set(['nl']));
  });

  test('explains a failed login in the chosen language', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Vul je gebruikersnaam in').fill(uniqueUser());
    await page.getByPlaceholder('Vul je wachtwoord in').fill('wrong-password');
    await page.getByRole('button', { name: 'Inloggen', exact: true }).click();
    await expect(page.getByText('Onjuiste gebruikersnaam of onjuist wachtwoord')).toBeVisible();

    await languagePicker(page, 'Taal').selectOption('Deutsch');
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await expect(page.getByText('Falscher Benutzername oder falsches Passwort')).toBeVisible();
  });

  test('keeps the language of the account after a reload, a logout and on another device', async ({
    page,
    browser,
  }) => {
    const username = await registerInDutch(page);
    await page.goto('/settings/general');
    await languagePicker(page, 'Taal').selectOption('Français');
    await page.getByRole('button', { name: 'Voorkeuren opslaan' }).click();
    await expect(page.getByText('Préférences enregistrées.')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Paramètres généraux' })).toBeVisible();
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await expect(page.getByRole('heading', { name: 'Bienvenue sur Bunker46' })).toBeVisible();

    const other = await browser.newContext({ locale: 'en-US' });
    const otherPage = await other.newPage();
    await otherPage.goto('/login');
    await otherPage.getByPlaceholder('Enter username').fill(username);
    await otherPage.getByPlaceholder('Enter password').fill(DEFAULT_PASSWORD);
    await otherPage.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(otherPage.getByRole('heading', { name: 'Tableau de bord' })).toBeVisible();
    await other.close();
  });

  test('writes dates for the language, unless a format is chosen', async ({ page }) => {
    const today = new Date();
    const day = String(today.getDate()).padStart(2, '0');
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const year = today.getFullYear();
    const memberSince = async (expected: string) => {
      await page.goto('/settings/profile');
      await expect(page.getByText(expected, { exact: true })).toBeVisible();
    };

    await registerInDutch(page);
    await memberSince(`${day}-${month}-${year}`);

    await page.goto('/settings/general');
    await expect(page.getByRole('radio', { name: /Taal en regio volgen/ })).toBeChecked();
    await languagePicker(page, 'Taal').selectOption('Deutsch');
    await page.getByRole('button', { name: 'Voorkeuren opslaan' }).click();
    await expect(page.getByText('Einstellungen gespeichert.')).toBeVisible();
    await memberSince(`${day}.${month}.${year}`);

    await page.goto('/settings/general');
    await page.getByRole('radio', { name: /YYYY-MM-DD/ }).click();
    await page.getByRole('button', { name: 'Einstellungen speichern' }).click();
    await expect(page.getByText('Einstellungen gespeichert.')).toBeVisible();
    await memberSince(`${year}-${month}-${day}`);
  });
});

test.describe('in a browser with a language that is not available', () => {
  test.use({ locale: 'ja-JP' });

  test('starts in English', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Welcome to Bunker46' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});
