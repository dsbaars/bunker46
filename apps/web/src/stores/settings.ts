import { atom } from 'nanostores';
import localforage from 'localforage';
import type { UserSettingsDto } from '@bunker46/shared-types';
import { useUiStore } from './ui.js';

const settingsStorage = localforage.createInstance({ name: 'bunker46-settings' });

interface SettingsState {
  dateFormat: string;
  timeFormat: string;
}

const DEFAULTS: SettingsState = { dateFormat: 'locale', timeFormat: '12h' };

const $settings = atom<SettingsState>({ ...DEFAULTS });

export function useSettingsStore() {
  return {
    get dateFormat() {
      return $settings.get().dateFormat;
    },
    get timeFormat() {
      return $settings.get().timeFormat;
    },

    set(patch: Partial<SettingsState>) {
      const next = { ...$settings.get(), ...patch };
      $settings.set(next);
      settingsStorage.setItem('settings', next);
    },

    async restore() {
      const saved = await settingsStorage.getItem<SettingsState>('settings');
      if (saved) $settings.set(saved);
    },

    async load(accessToken: string) {
      try {
        const res = await fetch('/api/users/me/settings', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!res.ok) return;
        const { dateFormat, timeFormat, language }: UserSettingsDto = await res.json();
        this.set({ dateFormat, timeFormat });
        if (language) await useUiStore().setLanguage(language);
      } catch {
        // keep local cache
      }
    },

    clear() {
      $settings.set({ ...DEFAULTS });
      settingsStorage.removeItem('settings');
    },
  };
}

export { $settings };
