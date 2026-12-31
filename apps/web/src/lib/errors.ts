import { i18n, type MessageKey } from '@/i18n';

/** A failed request to the server. The status is 0 when the server could not be reached. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** One of `API_ERROR_CODES`, for errors that have a translated text. */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** An error of the web interface itself, with a translated text. */
export class LocalizedError extends Error {
  constructor(readonly key: MessageKey) {
    super(key);
    this.name = 'LocalizedError';
  }
}

function errorKey(err: unknown): string | null {
  if (err instanceof LocalizedError) return err.key;
  if (err instanceof ApiError) {
    if (err.code && i18n.global.te(`errors.codes.${err.code}`, 'en')) {
      return `errors.codes.${err.code}`;
    }
    if (err.status === 0) return 'errors.network';
    if (err.status === 401) return 'errors.sessionExpired';
    if (err.status === 429) return 'errors.tooManyRequests';
    if (err.status >= 500) return 'errors.server';
    return null;
  }
  // From the passkey window of the browser.
  if (err instanceof Error) {
    if (err.name === 'NotAllowedError' || err.name === 'AbortError')
      return 'errors.passkeyCancelled';
    if (err.name === 'InvalidStateError') return 'errors.passkeyExists';
  }
  return null;
}

/** The text to show for an error, in the user's language when there is a translation. */
export function errorText(err: unknown, fallback: MessageKey): string {
  const key = errorKey(err);
  if (key) return i18n.global.t(key);
  return (err instanceof Error && err.message) || i18n.global.t(fallback);
}
