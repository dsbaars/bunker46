import { atom } from 'nanostores';
import localforage from 'localforage';
import type { Language } from '@bunker46/shared-types/language';
import { applyLanguage } from '@/i18n';

const uiStorage = localforage.createInstance({ name: 'bunker46-ui' });

interface UiState {
  sidebarCollapsed: boolean;
  theme: 'dark' | 'light';
  defaultKeyId: string | null;
  /** Null until the user chooses one. It is kept here, because it also applies after logging out. */
  language: Language | null;
}

const DEFAULTS: UiState = {
  sidebarCollapsed: false,
  theme: 'dark',
  defaultKeyId: null,
  language: null,
};

const $ui = atom<UiState>({ ...DEFAULTS });

export function useUiStore() {
  return {
    get sidebarCollapsed() {
      return $ui.get().sidebarCollapsed;
    },
    get theme() {
      return $ui.get().theme;
    },

    toggleSidebar() {
      const next = { ...$ui.get(), sidebarCollapsed: !$ui.get().sidebarCollapsed };
      $ui.set(next);
      uiStorage.setItem('ui', next);
    },

    setTheme(theme: 'dark' | 'light') {
      const next = { ...$ui.get(), theme };
      $ui.set(next);
      uiStorage.setItem('ui', next);
      document.documentElement.classList.toggle('dark', theme === 'dark');
    },

    setDefaultKey(id: string | null) {
      const next = { ...$ui.get(), defaultKeyId: id };
      $ui.set(next);
      uiStorage.setItem('ui', next);
    },

    get language() {
      return $ui.get().language;
    },

    async setLanguage(language: Language) {
      const next = { ...$ui.get(), language };
      $ui.set(next);
      uiStorage.setItem('ui', next);
      await applyLanguage(language);
    },

    get defaultKeyId() {
      return $ui.get().defaultKeyId;
    },

    async restore() {
      const saved = await uiStorage.getItem<Partial<UiState>>('ui');
      if (saved) {
        // What was saved by an older version lacks the newer settings.
        const state = { ...DEFAULTS, ...saved };
        $ui.set(state);
        document.documentElement.classList.toggle('dark', state.theme === 'dark');
      }
    },
  };
}

export { $ui };
