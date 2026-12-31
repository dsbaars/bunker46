import type { Messages } from './index';

// Lets the editor complete the keys of `t()`.
declare module 'vue-i18n' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface DefineLocaleMessage extends Messages {}
}
