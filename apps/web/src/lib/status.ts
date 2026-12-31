import { i18n } from '@/i18n';

/** The status of a connection or the result of a request, in the user's language. */
export function statusText(status: string): string {
  const key = `status.${status}`;
  // Show a value that a newer server may send as it is.
  return i18n.global.te(key, 'en') ? i18n.global.t(key) : status;
}
