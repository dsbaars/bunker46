import { computed } from 'vue';
import { createI18n } from 'vue-i18n';
import { DEFAULT_LANGUAGE, languageOf, type Language } from '@bunker46/shared-types/language';
import en from '@/locales/en.json';

export type Messages = typeof en;

type Paths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Paths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

/** A key of `en.json`. `t()` accepts any string, so use this type for keys that are kept in a variable. */
export type MessageKey = Paths<Messages>;

/** Every language in its own language, so that it can be found by who speaks it. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  nl: 'Nederlands',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
};

/** The locale for dates when the browser does not list a region for the language. */
const DEFAULT_LOCALES: Record<Language, string> = {
  en: 'en-US',
  nl: 'nl-NL',
  de: 'de-DE',
  fr: 'fr-FR',
  es: 'es-ES',
};

// English is always there, because a text without a translation falls back to it.
const loaders: Record<Exclude<Language, 'en'>, () => Promise<{ default: object }>> = {
  nl: () => import('@/locales/nl.json'),
  de: () => import('@/locales/de.json'),
  fr: () => import('@/locales/fr.json'),
  es: () => import('@/locales/es.json'),
};

export const i18n = createI18n({
  legacy: false,
  locale: DEFAULT_LANGUAGE as string,
  fallbackLocale: DEFAULT_LANGUAGE,
  messages: { en } as Record<string, Messages>,
  // French uses the singular for 0.
  pluralRules: { fr: (n: number) => (Math.abs(n) > 1 ? 1 : 0) },
});

export const language = computed(() => i18n.global.locale.value as Language);

/** The language with the region of the browser, for dates: `de` becomes `de-AT` in Austria. */
export function localeFor(lang: Language): string {
  const fromBrowser = navigator.languages.find((l) => languageOf(l) === lang && l.includes('-'));
  return fromBrowser ?? DEFAULT_LOCALES[lang];
}
export const locale = computed(() => localeFor(language.value));

/** The first language of the browser that the interface is translated into. */
export function detectLanguage(): Language {
  for (const browserLanguage of navigator.languages) {
    const supported = languageOf(browserLanguage);
    if (supported) return supported;
  }
  return DEFAULT_LANGUAGE;
}

let latestRequest = 0;

/** Show the interface in a language. When its texts cannot be loaded, the language stays the same. */
export async function applyLanguage(lang: Language): Promise<void> {
  const request = ++latestRequest;
  if (lang !== 'en' && !i18n.global.availableLocales.includes(lang)) {
    try {
      const messages = await loaders[lang]();
      i18n.global.setLocaleMessage(lang, messages.default as Messages);
    } catch (err) {
      console.error(`Could not load the texts for "${lang}"`, err);
      return;
    }
  }
  // Another language was chosen while this one was loading.
  if (request !== latestRequest) return;
  i18n.global.locale.value = lang;
  document.documentElement.lang = lang;
}
