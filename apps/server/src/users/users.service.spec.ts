import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@/generated/prisma/client.js';
import type { User } from '@/generated/prisma/client.js';
import { UsersService } from './users.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

vi.mock('argon2', () => ({
  hash: vi.fn().mockResolvedValue('hashed-password'),
  verify: vi.fn().mockResolvedValue(true),
}));

import * as argon2 from 'argon2';

const mockUser: User = {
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

describe('UsersService', () => {
  let usersService: UsersService;
  let prisma: Partial<PrismaService>;

  beforeEach(() => {
    prisma = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      user: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(mockUser),
        update: vi.fn().mockResolvedValue(mockUser),
        count: vi.fn().mockResolvedValue(0),
      },
      session: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    // Run interactive transactions inline against the same mocked client.
    prisma.$transaction = vi.fn((cb: (tx: PrismaService) => unknown) =>
      Promise.resolve(cb(prisma as PrismaService)),
    ) as PrismaService['$transaction'];
    usersService = new UsersService(prisma as PrismaService);
    vi.mocked(argon2.hash).mockResolvedValue('hashed-password');
    vi.mocked(argon2.verify).mockResolvedValue(true);
  });

  describe('create', () => {
    it('should throw when username taken', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      await expect(usersService.create('testuser', 'password')).rejects.toThrow(ConflictException);
      expect(prisma.user?.create).not.toHaveBeenCalled();
    });

    it('should create user with hashed password', async () => {
      const result = await usersService.create('newuser', 'password');
      expect(prisma.user?.findUnique).toHaveBeenCalledWith({ where: { username: 'newuser' } });
      expect(argon2.hash).toHaveBeenCalledWith('password');
      expect(prisma.user?.create).toHaveBeenCalledWith({
        data: { username: 'newuser', passwordHash: 'hashed-password' },
      });
      expect(result).toEqual(mockUser);
    });

    it('creates the first account atomically when registration is disabled and the table is empty', async () => {
      vi.mocked(prisma.user!.count!).mockResolvedValue(0);
      const result = await usersService.create('owner', 'password', {
        allowWhenUsersExist: false,
      });
      // Count + insert run inside one advisory-locked transaction.
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.$executeRaw).toHaveBeenCalled();
      expect(prisma.user?.create).toHaveBeenCalledWith({
        data: { username: 'owner', passwordHash: 'hashed-password' },
      });
      expect(result).toEqual(mockUser);
    });

    it('rejects the bootstrap account when a user already exists', async () => {
      vi.mocked(prisma.user!.count!).mockResolvedValue(1);
      await expect(
        usersService.create('owner', 'password', { allowWhenUsersExist: false }),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.user?.create).not.toHaveBeenCalled();
    });

    it('skips the empty-table guard when registration is allowed', async () => {
      vi.mocked(prisma.user!.count!).mockResolvedValue(5);
      const result = await usersService.create('newuser', 'password', {
        allowWhenUsersExist: true,
      });
      expect(prisma.user?.count).not.toHaveBeenCalled();
      expect(result).toEqual(mockUser);
    });

    it('maps a P2002 unique-violation race to a ConflictException', async () => {
      const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      });
      vi.mocked(prisma.user!.create!).mockRejectedValueOnce(p2002);
      await expect(usersService.create('newuser', 'password')).rejects.toThrow(ConflictException);
    });
  });

  describe('findByUsername', () => {
    it('should return user when found', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      const result = await usersService.findByUsername('testuser');
      expect(result).toEqual(mockUser);
    });

    it('should return null when not found', async () => {
      const result = await usersService.findByUsername('nobody');
      expect(result).toBeNull();
    });
  });

  describe('findById', () => {
    it('should return user when found', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      const result = await usersService.findById('user-1');
      expect(result).toEqual(mockUser);
    });

    it('should throw when not found', async () => {
      await expect(usersService.findById('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('verifyPassword', () => {
    it('should return true when password matches', async () => {
      const result = await usersService.verifyPassword(mockUser, 'password');
      expect(result).toBe(true);
    });

    it('should return false when password does not match', async () => {
      vi.mocked(argon2.verify).mockResolvedValue(false);
      const result = await usersService.verifyPassword(mockUser, 'wrong');
      expect(result).toBe(false);
    });

    it('does the same work without a user, and never accepts the password', async () => {
      expect(await usersService.verifyPassword(null, 'password')).toBe(false);
      expect(argon2.verify).toHaveBeenLastCalledWith('hashed-password', 'password');
    });
  });

  describe('confirmPassword', () => {
    beforeEach(() => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
    });

    it('accepts the current password', async () => {
      await expect(usersService.confirmPassword('user-1', 'password')).resolves.toBeUndefined();
    });

    it.each([['wrong'], [undefined], [''], [{}]])('refuses %j', async (password) => {
      vi.mocked(argon2.verify).mockResolvedValue(false);
      const error = await usersService.confirmPassword('user-1', password).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toMatchObject({
        code: 'CURRENT_PASSWORD_INCORRECT',
      });
    });
  });

  describe('updatePassword', () => {
    it('should throw when current password incorrect', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      await expect(usersService.updatePassword('user-1', 'wrong', 'newpass')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should update password and revoke all sessions when no session is kept', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      vi.mocked(prisma.user!.update!).mockResolvedValue({ ...mockUser, passwordHash: 'newhash' });
      await usersService.updatePassword('user-1', 'current', 'newpass');
      expect(prisma.user?.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { passwordHash: 'hashed-password' },
      });
      // H1: every session is invalidated on password change.
      expect(prisma.session?.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    });

    it('should keep the current session and revoke the others (H1)', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      await usersService.updatePassword('user-1', 'current', 'newpass', 'session-current');
      expect(prisma.session?.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', id: { not: 'session-current' } },
      });
    });

    it('should not revoke any session when the current password is wrong', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      vi.mocked(argon2.verify).mockResolvedValue(false);
      await expect(usersService.updatePassword('user-1', 'wrong', 'newpass')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(prisma.session?.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('updateTotpSecret', () => {
    it('should turn on TOTP and end every session in one transaction', async () => {
      const calls: string[] = [];
      const tx = {
        user: { update: vi.fn(async () => calls.push('update')) },
        session: { deleteMany: vi.fn(async () => calls.push('deleteMany')) },
        recoveryCode: {
          deleteMany: vi.fn(async () => calls.push('remove codes')),
          createMany: vi.fn(async () => calls.push('store codes')),
        },
      };
      prisma.$transaction = vi.fn((cb: (client: unknown) => unknown) =>
        Promise.resolve(cb(tx)),
      ) as unknown as PrismaService['$transaction'];

      await usersService.updateTotpSecret('user-1', 'encrypted', ['hash']);

      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { totpSecret: 'encrypted', totpEnabled: true },
      });
      // No exception for the current session: that one was made without a second factor too.
      expect(tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
      expect(tx.recoveryCode.createMany).toHaveBeenCalledWith({
        data: [{ userId: 'user-1', codeHash: 'hash' }],
      });
      expect(calls).toEqual(['update', 'deleteMany', 'remove codes', 'store codes']);
    });
  });

  describe('getUserSettings', () => {
    it('should return date format, time format and language', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue(mockUser);
      const result = await usersService.getUserSettings('user-1');
      expect(result).toEqual({ dateFormat: 'MM/DD/YYYY', timeFormat: '12h', language: null });
    });

    it('should treat a language that is no longer supported as not chosen', async () => {
      vi.mocked(prisma.user!.findUnique!).mockResolvedValue({ ...mockUser, language: 'tlh' });
      expect((await usersService.getUserSettings('user-1')).language).toBeNull();
    });
  });

  describe('updateUserSettings', () => {
    it('should update dateFormat, timeFormat and language', async () => {
      vi.mocked(prisma.user!.update!).mockResolvedValue({
        ...mockUser,
        dateFormat: 'DD/MM/YYYY',
        timeFormat: '24h',
        language: 'nl',
      });
      const result = await usersService.updateUserSettings('user-1', {
        dateFormat: 'DD/MM/YYYY',
        timeFormat: '24h',
        language: 'nl',
      });
      expect(prisma.user?.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { dateFormat: 'DD/MM/YYYY', timeFormat: '24h', language: 'nl' },
      });
      expect(result).toEqual({ dateFormat: 'DD/MM/YYYY', timeFormat: '24h', language: 'nl' });
    });
  });
});
