import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../src/auth/auth.service.js';
import { TotpService } from '../src/auth/totp.service.js';
import { EncryptionService } from '../src/common/crypto/encryption.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { UsersService } from '../src/users/users.service.js';

/** Opt-in, like the other DB integration tests: see audit-retention.int.spec.ts. */
const RUN = process.env['RUN_DB_TESTS'] === '1';
const SECRET = 'test-secret-with-at-least-32-characters';

describe.skipIf(!RUN)('sessions and recovery codes (DB integration)', () => {
  let prisma: PrismaService;
  let users: UsersService;
  let totp: TotpService;
  let auth: AuthService;
  const jwt = new JwtService({ secret: SECRET, signOptions: { expiresIn: '15m' } });

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_KEY', SECRET);
    prisma = new PrismaService();
    await prisma.onModuleInit();
    users = new UsersService(prisma);
    totp = new TotpService(new EncryptionService(), users);
    auth = new AuthService(prisma, users, jwt, totp, SECRET);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (prisma) await prisma.onModuleDestroy();
  });
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await prisma.user.deleteMany();
  });
  afterEach(() => vi.useRealTimers());

  const sessionOf = (accessToken: string) =>
    jwt.decode<{ sub: string; sessionId: string }>(accessToken).sessionId;
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const MINUTE = 60_000;

  it('replaces the refresh token and keeps the session', async () => {
    const first = await auth.register('bob', 'password');
    later(MINUTE);
    const second = await auth.refreshTokens(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(sessionOf(second.accessToken)).toBe(sessionOf(first.accessToken));
    later(MINUTE);
    const third = await auth.refreshTokens(second.refreshToken!);
    // Two tokens back: a browser that still has this one cannot be the one that uses the session.
    await expect(auth.refreshTokens(first.refreshToken)).rejects.toThrow('Invalid or expired');
    expect(third.refreshToken).toBeDefined();
    expect(await prisma.session.count()).toBe(1);
  });

  it('lets many tabs refresh at the same moment, and replaces the token once', async () => {
    const { refreshToken } = await auth.register('bob', 'password');
    const results = await Promise.all(
      Array.from({ length: 10 }, () => auth.refreshTokens(refreshToken)),
    );
    const replaced = results.filter((result) => result.refreshToken);
    expect(replaced).toHaveLength(1);
    expect(results.every((result) => result.accessToken)).toBe(true);
    later(MINUTE);
    expect((await auth.refreshTokens(replaced[0]!.refreshToken!)).refreshToken).toBeDefined();
  });

  it('accepts the previous token when the answer with the new one got lost, for a day', async () => {
    const { refreshToken } = await auth.register('bob', 'password');
    await auth.refreshTokens(refreshToken);
    later(60 * MINUTE);
    const again = await auth.refreshTokens(refreshToken);
    expect(again.refreshToken).toBeDefined();
    // A day after it was replaced, and not after it was last used.
    later(23 * 60 * MINUTE);
    await expect(auth.refreshTokens(refreshToken)).rejects.toThrow('Invalid or expired');
    expect((await auth.refreshTokens(again.refreshToken!)).refreshToken).toBeDefined();
  });

  it.each([
    ['the new token', 'new', 'late'],
    ['the token from the late answer', 'late', 'new'],
  ] as const)(
    'goes on with %s when a request with the old one arrives late',
    async (_name, kept, lost) => {
      const { refreshToken: old } = await auth.register('bob', 'password');
      const tokens = { new: (await auth.refreshTokens(old)).refreshToken!, late: '' };
      later(MINUTE);
      tokens.late = (await auth.refreshTokens(old)).refreshToken!;
      expect(tokens.late).toBeDefined();
      later(MINUTE);
      // The browser has one of the two. Using it ends the other one and the old one.
      const next = await auth.refreshTokens(tokens[kept]);
      expect(next.refreshToken).toBeDefined();
      for (const token of [tokens[lost], old]) {
        await expect(auth.refreshTokens(token)).rejects.toThrow('Invalid or expired');
      }
      later(MINUTE);
      expect((await auth.refreshTokens(next.refreshToken!)).refreshToken).toBeDefined();
      expect(await prisma.session.count()).toBe(1);
    },
  );

  it('gives every late request the same token, so none ends the one the browser has', async () => {
    const { refreshToken: old } = await auth.register('bob', 'password');
    await auth.refreshTokens(old);
    later(MINUTE);
    const first = await auth.refreshTokens(old);
    later(MINUTE);
    const second = await auth.refreshTokens(old);
    expect(first.refreshToken).toBeDefined();
    expect(second.refreshToken).toBe(first.refreshToken);
    // Also when the answer to either of them got lost.
    later(MINUTE);
    expect((await auth.refreshTokens(first.refreshToken!)).refreshToken).toBeDefined();
    await expect(auth.refreshTokens(old)).rejects.toThrow('Invalid or expired');
  });

  it('makes one alternate token when many late requests arrive together', async () => {
    const { refreshToken: old } = await auth.register('bob', 'password');
    await auth.refreshTokens(old);
    later(MINUTE);
    const results = await Promise.all(Array.from({ length: 10 }, () => auth.refreshTokens(old)));
    const alternate = results.filter((result) => result.refreshToken);
    expect(alternate).toHaveLength(1);
    await auth.logout(alternate[0]!.refreshToken!);
    expect(await prisma.session.count()).toBe(0);
  });

  it('ends after logout, also with the previous token, and when it expires', async () => {
    const { refreshToken } = await auth.register('bob', 'password');
    const { refreshToken: current } = await auth.refreshTokens(refreshToken);
    await auth.logout(refreshToken);
    await expect(auth.refreshTokens(current!)).rejects.toThrow('Invalid or expired');

    const other = await auth.login('bob', 'password');
    later(7 * 24 * 60 * MINUTE + 1);
    await expect(
      auth.refreshTokens((other as { refreshToken: string }).refreshToken),
    ).rejects.toThrow('Invalid or expired');
  });

  it('accepts each recovery code once, also when it is sent twice at the same moment', async () => {
    const { accessToken } = await auth.register('bob', 'password');
    const userId = jwt.decode<{ sub: string }>(accessToken).sub;
    const codes = await totp.enableTotp(userId, totp.generateSecret());
    expect(await prisma.session.count()).toBe(0);

    const results = await Promise.allSettled([
      auth.verifyRecoveryCode(userId, codes[0]),
      auth.verifyRecoveryCode(userId, codes[0]),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await users.getRecoveryCodeCount(userId)).toBe(9);

    const replaced = await totp.regenerateRecoveryCodes(userId);
    await expect(auth.verifyRecoveryCode(userId, codes[1])).rejects.toThrow('Invalid recovery');
    await auth.verifyRecoveryCode(userId, replaced[0]!.toLowerCase().replaceAll('-', ' '));

    await users.disableTotp(userId);
    expect(await users.getRecoveryCodeCount(userId)).toBe(0);
    await expect(totp.regenerateRecoveryCodes(userId)).rejects.toThrow('not enabled');
  });

  it('does not accept a code of another user', async () => {
    const ids = [];
    for (const name of ['bob', 'eve']) {
      const { accessToken } = await auth.register(name, 'password');
      ids.push(jwt.decode<{ sub: string }>(accessToken).sub);
    }
    const codes = await totp.enableTotp(ids[0]!, totp.generateSecret());
    await totp.enableTotp(ids[1]!, totp.generateSecret());
    await expect(auth.verifyRecoveryCode(ids[1]!, codes[0])).rejects.toThrow('Invalid recovery');
  });
});
