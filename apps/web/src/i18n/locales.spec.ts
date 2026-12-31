import { describe, expect, it } from 'vitest';
import { API_ERROR_CODES } from '@bunker46/shared-types';
import { LANGUAGES, type Language } from '@bunker46/shared-types/language';
import de from '@/locales/de.json';
import en from '@/locales/en.json';
import es from '@/locales/es.json';
import fr from '@/locales/fr.json';
import nl from '@/locales/nl.json';

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  return new Map(
    Object.entries(tree).flatMap(([key, value]) =>
      typeof value === 'string'
        ? [[`${prefix}${key}`, value] as const]
        : [...flatten(value, `${prefix}${key}.`)],
    ),
  );
}

const texts: Record<Language, Map<string, string>> = {
  en: flatten(en),
  nl: flatten(nl),
  de: flatten(de),
  fr: flatten(fr),
  es: flatten(es),
};
const others = LANGUAGES.filter((language) => language !== 'en');

const forms = (text: string) => text.split(' | ');
const variables = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
/** Names that apps and users have to recognise: sign_event, nsec1..., wss://, NIP-46. */
const technical = (text: string) =>
  [...text.matchAll(/[a-z]+(?:_[a-z]+)+|nsec1|\w+:\/\/|(?:NIP|BIP)-\d+|TOTP|bech32/g)]
    .map((m) => m[0])
    .sort();

// Characters that a translator cannot see: directional controls, zero-width space, word joiner and
// invisible operators, BOM, soft hyphen, Arabic letter mark.
const HIDDEN = /[\u202a-\u202e\u2066-\u2069\u200b\u2060-\u2064\ufeff\u00ad\u061c]/u;

describe('en', () => {
  it('has a text for every error code', () => {
    expect(Object.keys(en.errors.codes).sort()).toEqual([...API_ERROR_CODES].sort());
  });
});

describe.each(others)('%s', (language) => {
  const translated = [...texts[language]];

  it('has only keys that exist in English', () => {
    expect(translated.map(([key]) => key).filter((key) => !texts.en.has(key))).toEqual([]);
  });

  // Not an error, because the interface shows the English text.
  it('reports missing texts', () => {
    const missing = [...texts.en.keys()].filter((key) => !texts[language].has(key));
    if (missing.length > 0) console.warn(`${language} falls back to English for:`, missing);
  });

  it.each(translated)('%s fits the English text', (key, text) => {
    const english = texts.en.get(key) ?? '';
    expect(text.trim()).not.toBe('');
    expect(text).not.toMatch(HIDDEN);
    expect(text).not.toMatch(/<[a-z/!]/i);
    expect(technical(forms(text)[0]!)).toEqual(technical(forms(english)[0]!));
    for (const form of forms(text)) {
      expect(variables(form)).toEqual(variables(forms(english)[0]!));
    }
    // Only texts with {n} are counted, so only those can have a singular and a plural.
    expect(forms(text).length).toBeLessThanOrEqual(english.includes('{n}') ? 2 : 1);
  });

  it('uses different words for opposite actions', () => {
    const text = (key: string) => texts[language].get(key);
    expect(text('connectionDetail.approve')).not.toBe(text('connectionDetail.deny'));
    expect(text('connectionDetail.grantAll')).not.toBe(text('connectionDetail.revokeAll'));
    const statuses = [...texts[language]].filter(([key]) => key.startsWith('status.'));
    expect(new Set(statuses.map(([, value]) => value)).size).toBe(statuses.length);
  });
});
