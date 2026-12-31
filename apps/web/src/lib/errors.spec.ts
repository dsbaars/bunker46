import { afterEach, describe, expect, it } from 'vitest';
import { applyLanguage } from '@/i18n';
import { ApiError, errorText, LocalizedError } from './errors';

const named = (name: string) => Object.assign(new Error('Original text'), { name });

afterEach(() => applyLanguage('en'));

describe('errorText', () => {
  it.each([
    ['a known code', new ApiError('x', 401, 'INVALID_CREDENTIALS'), 'Invalid credentials'],
    ['no connection', new ApiError('Load failed', 0), 'Network error. Is the server running?'],
    [
      'an expired session',
      new ApiError('Unauthorized', 401),
      'Your session has expired. Please sign in again.',
    ],
    [
      'too many requests',
      new ApiError('ThrottlerException', 429),
      'Too many attempts. Please wait a moment and try again.',
    ],
    [
      'a server error',
      new ApiError('Internal', 502),
      'Something went wrong on the server. Please try again.',
    ],
    ['an unknown code', new ApiError('From the server', 400, 'NEW_CODE'), 'From the server'],
    [
      'a closed passkey window',
      named('NotAllowedError'),
      'The passkey window was closed or timed out. Please try again.',
    ],
    [
      'an existing passkey',
      named('InvalidStateError'),
      'This device already has a passkey for your account.',
    ],
    ['an error of the interface', new LocalizedError('keys.errors.invalidNsec'), 'Invalid nsec'],
    ['another error', new Error('Original text'), 'Original text'],
    ['an error without a text', new ApiError('', 400), 'Failed to save'],
    ['something else', 'oops', 'Failed to save'],
  ])('explains %s', (_name, err, expected) => {
    expect(errorText(err, 'errors.saveFailed')).toBe(expected);
  });

  it('uses the chosen language', async () => {
    await applyLanguage('nl');
    const err = new ApiError('Username already taken', 409, 'USERNAME_TAKEN');
    expect(errorText(err, 'register.errors.failed')).toBe('Deze gebruikersnaam is al in gebruik');
    expect(errorText(null, 'errors.saveFailed')).toBe('Opslaan mislukt');
  });
});
