// The web interface loads this file on its own before it shows anything, so keep Zod out of it.

/** Languages of the web interface. English is the source; a missing text falls back to it. */
export const LANGUAGES = ['en', 'nl', 'de', 'fr', 'es'] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'en';

/** The supported language of a locale such as `de-AT`, or null when there is none. */
export function languageOf(locale: string): Language | null {
  const language = locale.toLowerCase().split(/[-_]/, 1)[0];
  return LANGUAGES.find((l) => l === language) ?? null;
}

/** The locale itself when it is valid and in a supported language, else English. */
export function supportedLocale(locale: string | undefined): string {
  if (!locale || !languageOf(locale)) return DEFAULT_LANGUAGE;
  try {
    return Intl.getCanonicalLocales(locale)[0] ?? DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}
