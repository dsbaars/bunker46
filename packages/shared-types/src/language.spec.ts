import { describe, expect, it } from 'vitest';
import { languageOf, supportedLocale } from './language.js';

describe('languageOf', () => {
  it.each([
    ['nl', 'nl'],
    ['de-AT', 'de'],
    ['FR-ca', 'fr'],
    ['es_MX', 'es'],
    ['pt-BR', null],
    ['english', null],
    ['', null],
  ])('%s is %s', (locale, language) => {
    expect(languageOf(locale)).toBe(language);
  });
});

describe('supportedLocale', () => {
  it.each([
    ['de-AT', 'de-AT'],
    ['fr-ca', 'fr-CA'],
    [undefined, 'en'],
    ['ja-JP', 'en'],
    ['nl-not_a_locale!', 'en'],
  ])('%s becomes %s', (locale, expected) => {
    expect(supportedLocale(locale)).toBe(expected);
  });
});
