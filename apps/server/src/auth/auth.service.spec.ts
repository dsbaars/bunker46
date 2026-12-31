import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { UsersService } from '../users/users.service.js';
import type { JwtService } from '@nestjs/jwt';
import type { TotpService } from './totp.service.js';

/** Session row shape returned by prisma.session.findMany with listSessions select */
type SessionRow = {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  expiresAt: Date;
};

const TEST_JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
const hashRefreshToken = (token: string) =>
  createHmac('sha256', TEST_JWT_SECRET).update(`refresh-token:${token}`).digest('hex');

const mockUser = {
  id: 'user-1',
  username: 'testuser',
  passwordHash: 'hash',
  dateFormat: 'MM/DD/YYYY',
  language: null,
  timeFormat: '12h',
  totpEnabled: false,
  totpSecret: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('AuthService', () => {
  let authService: AuthService;
  let prisma: Partial<PrismaService>;
  let usersService: Partial<UsersService>;
  let jwtService: Partial<JwtService>;
  let totpService: Partial<TotpService>;

  beforeEach(() => {
    prisma = {
      session: {
        create: vi.fn().mockResolvedValue({
          id: 'session-1',
          userId: mockUser.id,
          refreshTokenHash: hashRefreshToken('rt'),
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          totpVerified: true,
          ipAddress: null,
          userAgent: null,
          createdAt: new Date(),
        }),
        findUnique: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        delete: vi.fn().mockResolvedValue(undefined),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    usersService = {
      create: vi.fn().mockResolvedValue(mockUser),
      findById: vi.fn().mockResolvedValue(mockUser),
      findByUsername: vi.fn().mockResolvedValue(mockUser),
      verifyPassword: vi.fn().mockResolvedValue(true),
    };
    jwtService = {
      signAsync: vi.fn().mockResolvedValue('access-token'),
    };
    totpService = {
      verifyToken: vi.fn().mockReturnValue(true),
    };
    authService = new AuthService(
      prisma as PrismaService,
      usersService as UsersService,
      jwtService as JwtService,
      totpService as TotpService,
      TEST_JWT_SECRET,
    );
  });

  describe('register', () => {
    it('should create user and return tokens', async () => {
      const result = await authService.register('testuser', 'password');
      expect(usersService.create).toHaveBeenCalledWith('testuser', 'password', undefined);
      expect(prisma.session?.create).toHaveBeenCalled();
      expect(jwtService.signAsync).toHaveBeenCalled();
      expect(result).toEqual({
        accessToken: 'access-token',
        refreshToken: expect.any(String),
        requiresTotp: false,
      });
    });

    it('stores the HMAC of the refresh token, never the plaintext', async () => {
      const result = await authService.register('testuser', 'password');
      const createArg = vi.mocked(prisma.session!.create!).mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(createArg.data['refreshToken']).toBeUndefined();
      expect(createArg.data['refreshTokenHash']).toBe(hashRefreshToken(result.refreshToken));
      // The stored value must differ from the token handed to the client.
      expect(createArg.data['refreshTokenHash']).not.toBe(result.refreshToken);
    });

    it('should pass session context to session create', async () => {
      await authService.register('u', 'p', {
        ipAddress: '1.2.3.4',
        userAgent: 'Mozilla/5.0',
      });
      expect(prisma.session?.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ipAddress: '1.2.3.4',
            userAgent: 'Mozilla/5.0',
          }),
        }),
      );
    });
  });

  describe('loginWithPasskey', () => {
    it('should return tokens for valid userId', async () => {
      const result = await authService.loginWithPasskey('user-1');
      expect(usersService.findById).toHaveBeenCalledWith('user-1');
      expect(result.accessToken).toBe('access-token');
      expect(result.refreshToken).toBeDefined();
    });
  });

  describe('login', () => {
    it('should throw when user not found', async () => {
      vi.mocked(usersService.findByUsername!).mockResolvedValue(null);
      await expect(authService.login('nobody', 'pass')).rejects.toThrow(UnauthorizedException);
    });

    it('should throw when password invalid', async () => {
      vi.mocked(usersService.verifyPassword!).mockResolvedValue(false);
      await expect(authService.login('testuser', 'wrong')).rejects.toThrow(UnauthorizedException);
    });

    it('should return tokens when no TOTP', async () => {
      const result = await authService.login('testuser', 'password');
      expect(result.requiresTotp).toBe(false);
      expect(result.accessToken).toBe('access-token');
      expect(result.refreshToken).toBeDefined();
    });

    it('should return requiresTotp and partialToken when TOTP enabled', async () => {
      vi.mocked(usersService.findByUsername!).mockResolvedValue({
        ...mockUser,
        totpEnabled: true,
      });
      const result = await authService.login('testuser', 'password');
      expect(result.requiresTotp).toBe(true);
      expect(result.partialToken).toBe('access-token');
      expect(result.refreshToken).toBeUndefined();
    });
  });

  describe('verifyTotp', () => {
    it('should throw when TOTP not enabled', async () => {
      vi.mocked(usersService.findById!).mockResolvedValue({
        ...mockUser,
        totpEnabled: false,
        totpSecret: null,
      });
      await expect(authService.verifyTotp('user-1', '123456')).rejects.toThrow(ForbiddenException);
    });

    it('should throw when code invalid', async () => {
      vi.mocked(usersService.findById!).mockResolvedValue({
        ...mockUser,
        totpEnabled: true,
        totpSecret: 'encrypted',
      });
      vi.mocked(totpService.verifyToken!).mockReturnValue(false);
      await expect(authService.verifyTotp('user-1', '000000')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should return tokens when code valid', async () => {
      vi.mocked(usersService.findById!).mockResolvedValue({
        ...mockUser,
        totpEnabled: true,
        totpSecret: 'encrypted',
      });
      const result = await authService.verifyTotp('user-1', '123456');
      expect(result.requiresTotp).toBe(false);
      expect(result.accessToken).toBe('access-token');
    });
  });

  describe('verifyTotp limit per user', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.mocked(usersService.findById!).mockImplementation(async (id) => ({
        ...mockUser,
        id,
        role: 'USER',
        shareRelayConnections: true,
        totpEnabled: true,
        totpSecret: 'encrypted',
      }));
      vi.mocked(totpService.verifyToken!).mockImplementation((_secret, code) => code === 'right');
    });
    afterEach(() => vi.useRealTimers());

    const guess = async (code: string, userId = 'user-1') =>
      authService.verifyTotp(userId, code, { ipAddress: `198.51.100.${Math.random()}` }).then(
        () => 200,
        (err) => err.getStatus() as number,
      );
    const guesses = async (codes: string[]) => {
      const results: number[] = [];
      for (const code of codes) results.push(await guess(code));
      return results;
    };
    const wrong = (count: number) => Array<string>(count).fill('wrong');

    it('refuses every code after 5 wrong ones, whatever the IP address', async () => {
      expect(await guesses([...wrong(5), 'wrong', 'right'])).toEqual([
        401, 401, 401, 401, 401, 429, 429,
      ]);
      expect(totpService.verifyToken).toHaveBeenCalledTimes(5);
      expect(prisma.session?.create).not.toHaveBeenCalled();
    });

    it('gives parallel requests no extra guesses', async () => {
      const results = await Promise.all(wrong(20).map((code) => guess(code)));
      expect(results.filter((status) => status === 401)).toHaveLength(5);
    });

    it('does not block other users', async () => {
      await guesses(wrong(5));
      expect(await guess('right', 'user-2')).toBe(200);
    });

    it('accepts codes again after 15 minutes', async () => {
      await guesses(wrong(5));
      vi.advanceTimersByTime(15 * 60_000 - 1);
      expect(await guess('right')).toBe(429);
      vi.advanceTimersByTime(1);
      expect(await guess('right')).toBe(200);
    });

    it('starts counting again after a right code', async () => {
      expect(await guesses([...wrong(4), 'right', ...wrong(5)])).toEqual([
        401, 401, 401, 401, 200, 401, 401, 401, 401, 401,
      ]);
    });
  });

  describe('refreshTokens', () => {
    it('should throw when session not found', async () => {
      vi.mocked(prisma.session!.findUnique!).mockResolvedValue(null);
      await expect(authService.refreshTokens('bad-refresh')).rejects.toThrow(UnauthorizedException);
    });

    it('should throw when session expired', async () => {
      vi.mocked(prisma.session!.findUnique!).mockResolvedValue({
        id: 's1',
        userId: mockUser.id,
        refreshTokenHash: hashRefreshToken('rt'),
        expiresAt: new Date(Date.now() - 1000),
        totpVerified: true,
        ipAddress: null,
        userAgent: null,
        createdAt: new Date(),
        user: mockUser,
      });
      await expect(authService.refreshTokens('rt')).rejects.toThrow(UnauthorizedException);
    });

    it('should return new tokens and delete old session', async () => {
      vi.mocked(prisma.session!.findUnique!).mockResolvedValue({
        id: 's1',
        userId: mockUser.id,
        refreshTokenHash: hashRefreshToken('rt'),
        expiresAt: new Date(Date.now() + 86400000),
        totpVerified: true,
        ipAddress: null,
        userAgent: null,
        createdAt: new Date(),
        user: mockUser,
      });
      const result = await authService.refreshTokens('rt');
      // Look up by the hash of the presented token, never the plaintext.
      expect(prisma.session?.findUnique).toHaveBeenCalledWith({
        where: { refreshTokenHash: hashRefreshToken('rt') },
        include: { user: true },
      });
      expect(prisma.session?.delete).toHaveBeenCalledWith({ where: { id: 's1' } });
      expect(result.accessToken).toBe('access-token');
    });
  });

  describe('logout', () => {
    it('should delete sessions by hashed refresh token (never the plaintext)', async () => {
      await authService.logout('refresh-token');
      expect(prisma.session?.deleteMany).toHaveBeenCalledWith({
        where: { refreshTokenHash: hashRefreshToken('refresh-token') },
      });
    });
  });

  describe('listSessions', () => {
    it('should return sessions with current flag', async () => {
      const sessions = [
        {
          id: 's1',
          userAgent: 'Chrome',
          ipAddress: '1.2.3.4',
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 86400),
        },
        {
          id: 's2',
          userAgent: null,
          ipAddress: null,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 86400),
        },
      ];
      vi.mocked(prisma.session!.findMany!).mockResolvedValue(sessions as SessionRow[]);
      const result = await authService.listSessions('user-1', 's1');
      expect(result).toHaveLength(2);
      expect(result[0].current).toBe(true);
      expect(result[1].current).toBe(false);
      expect(result[0].userAgent).toBe('Chrome');
      expect(result[0].ipAddress).toBe('1.2.3.4');
    });
  });

  describe('revokeSession', () => {
    it('should delete session by id and userId', async () => {
      await authService.revokeSession('user-1', 'session-1');
      expect(prisma.session?.deleteMany).toHaveBeenCalledWith({
        where: { id: 'session-1', userId: 'user-1' },
      });
    });
  });

  describe('revokeAllOtherSessions', () => {
    it('should delete all sessions when keepSessionId not provided', async () => {
      await authService.revokeAllOtherSessions('user-1');
      expect(prisma.session?.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
    });

    it('should delete all sessions except keepSessionId', async () => {
      await authService.revokeAllOtherSessions('user-1', 'keep-session');
      expect(prisma.session?.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', id: { not: 'keep-session' } },
      });
    });
  });
});
