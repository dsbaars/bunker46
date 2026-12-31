import { resolve } from 'node:path';
import vueConfig from '@bunker46/eslint-config/vue';
import vueI18n from '@intlify/eslint-plugin-vue-i18n';

export default [
  ...vueConfig,
  {
    files: ['src/**/*.vue', 'src/**/*.ts'],
    plugins: { '@intlify/vue-i18n': vueI18n },
    settings: {
      'vue-i18n': {
        localeDir: resolve(import.meta.dirname, 'src/locales/en.json'),
        messageSyntaxVersion: '^11.0.0',
      },
    },
    rules: {
      // t() accepts any string, so TypeScript does not find a wrong key.
      '@intlify/vue-i18n/no-missing-keys': 'error',
      '@intlify/vue-i18n/no-raw-text': [
        'error',
        {
          attributes: { '/.+/': ['title', 'placeholder', 'alt', 'aria-label', 'tooltip'] },
          // Text without letters, and names that are the same in every language.
          ignorePattern:
            "^[^\\p{L}]*$|^(Bunker46|QR|npub|nsec1\\.\\.\\.|NIP-06|ms|m/44'/1237'/<account>'/0/0|connect|ping|get_public_key|switch_relays|logout|(bunker|nostrconnect|wss)://\\S*)$",
        },
      ],
    },
  },
  {
    ignores: ['dist/', 'node_modules/', 'coverage/', 'playwright-report/'],
  },
];
