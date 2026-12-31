import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLanguage, detectLanguage, i18n, language, locale, localeFor } from './index';

const { t } = i18n.global;
const browserLanguages = (...languages: string[]) =>
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);

beforeEach(() => browserLanguages('en-US'));
afterEach(async () => {
  vi.restoreAllMocks();
  await applyLanguage('en');
});

describe('detectLanguage', () => {
  it.each([
    [['de-AT', 'en'], 'de'],
    [['pt-BR', 'es-MX', 'en'], 'es'],
    [['ja-JP'], 'en'],
    [[], 'en'],
  ])('%j gives %s', (languages, expected) => {
    browserLanguages(...languages);
    expect(detectLanguage()).toBe(expected);
  });
});

describe('localeFor', () => {
  it('takes the region from the browser', () => {
    browserLanguages('nl', 'nl-BE', 'en-GB');
    expect(localeFor('nl')).toBe('nl-BE');
    expect(localeFor('en')).toBe('en-GB');
  });

  it('has a region for a language that the browser does not list', () => {
    expect(localeFor('fr')).toBe('fr-FR');
  });
});

describe('applyLanguage', () => {
  it('loads and shows a language', async () => {
    await applyLanguage('nl');
    expect(language.value).toBe('nl');
    expect(locale.value).toBe('nl-NL');
    expect(document.documentElement.lang).toBe('nl');
    expect(t('common.cancel')).toBe('Annuleren');
  });

  it('shows the language that was chosen last', async () => {
    await Promise.all([applyLanguage('fr'), applyLanguage('de'), applyLanguage('en')]);
    expect(language.value).toBe('en');
  });

  it('falls back to English for a text without a translation', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await applyLanguage('es');
    const messages = i18n.global.getLocaleMessage('es');
    i18n.global.setLocaleMessage('es', { ...messages, common: {} } as typeof messages);
    expect(t('common.cancel')).toBe('Cancel');
    expect(t('login.or')).toBe('o');
    i18n.global.setLocaleMessage('es', messages);
  });

  it('counts with the rules of the language', async () => {
    expect(t('connectionDetail.pendingRequests', 1)).toContain('1 permission request awaiting');
    expect(t('connectionDetail.pendingRequests', 2)).toContain('2 permission requests awaiting');
    await applyLanguage('fr');
    expect(t('connections.logs', 0)).toBe('0 journal');
    expect(t('connections.logs', 2)).toBe('2 journaux');
  });
});

describe('applyLanguage without a connection', () => {
  it('keeps the current language', async () => {
    vi.resetModules();
    vi.doMock('@/locales/de.json', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fresh = await import('./index');
    await fresh.applyLanguage('de');
    expect(fresh.language.value).toBe('en');
    vi.doUnmock('@/locales/de.json');
  });
});
