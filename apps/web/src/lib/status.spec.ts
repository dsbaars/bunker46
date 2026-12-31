import { afterEach, expect, it } from 'vitest';
import { applyLanguage } from '@/i18n';
import { statusText } from './status';

afterEach(() => applyLanguage('en'));

it('translates a status and shows an unknown one as it is', async () => {
  expect(statusText('REVOKED')).toBe('REVOKED');
  await applyLanguage('de');
  expect(statusText('REVOKED')).toBe('WIDERRUFEN');
  expect(statusText('SOMETHING_NEW')).toBe('SOMETHING_NEW');
});
