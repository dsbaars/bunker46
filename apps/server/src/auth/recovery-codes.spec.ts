import { describe, expect, it } from 'vitest';
import { generateRecoveryCodes, hashRecoveryCode } from './recovery-codes.js';

describe('recovery codes', () => {
  it('makes 10 different codes that are easy to read, with the hash of each', () => {
    const { codes, hashes } = generateRecoveryCodes('u1');
    expect(new Set(codes).size).toBe(10);
    for (const code of codes)
      expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(hashes).toEqual(codes.map((code) => hashRecoveryCode('u1', code)));
  });

  it('accepts a code that was typed a little differently', () => {
    const hash = hashRecoveryCode('u1', '01AB-CDEF-GHJK-MNPQ');
    expect(hashRecoveryCode('u1', ' o1ab cdef ghjk mnpq ')).toBe(hash);
    expect(hashRecoveryCode('u1', 'OLABCDEFGHJKMNPQ')).toBe(hash);
    expect(hashRecoveryCode('u1', '01AB-CDEF-GHJK-MNPR')).not.toBe(hash);
  });

  it('gives the same code another hash for another user', () => {
    expect(hashRecoveryCode('u1', 'A')).not.toBe(hashRecoveryCode('u2', 'A'));
  });
});
