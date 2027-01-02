import { createHash, randomBytes } from 'node:crypto';

const CODE_COUNT = 10;
/** Crockford's base32: no I, L, O or U, so that a code is not misread from paper. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** 16 characters of 5 bits. Too many to guess, so these codes need no limit on attempts. */
const CODE_LENGTH = 16;

function generateCode(): string {
  // 256 is a multiple of 32, so every character is equally likely.
  const chars = Array.from(randomBytes(CODE_LENGTH), (byte) => ALPHABET.charAt(byte % 32));
  return chars.join('').replace(/.{4}(?=.)/g, '$&-');
}

/**
 * What is stored of a code. A plain hash is enough for a random value of 80 bits. It does not use a
 * key of the server: the codes must still work when a lost ENCRYPTION_KEY makes TOTP secrets
 * unreadable. Small typing differences, such as lower case or an O for a zero, do not matter.
 */
export function hashRecoveryCode(userId: string, code: string): string {
  const normalized = code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return createHash('sha256').update(`recovery-code:${userId}:${normalized}`).digest('hex');
}

/** New codes, to show once, with the hashes to store. */
export function generateRecoveryCodes(userId: string): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: CODE_COUNT }, generateCode);
  return { codes, hashes: codes.map((code) => hashRecoveryCode(userId, code)) };
}
