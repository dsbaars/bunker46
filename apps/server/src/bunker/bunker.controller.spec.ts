import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey } from 'nostr-tools/pure';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BunkerController } from './bunker.controller.js';

describe('BunkerController', () => {
  describe('generateBunkerUri', () => {
    const registerPendingSecret = vi.fn();
    const controller = new BunkerController(
      { registerPendingSecret, syncUser: vi.fn() } as never,
      {} as never,
      { buildBunkerUri: vi.fn() } as never,
      {} as never,
      {
        nsecKey: { findUnique: vi.fn().mockResolvedValue({ userId: 'user-1', publicKey: 'pub' }) },
        relayConfig: { findMany: vi.fn().mockResolvedValue([]) },
      } as never,
      [],
    );
    const generate = (permissions?: unknown) =>
      controller.generateBunkerUri({ user: { sub: 'user-1' } } as never, {
        nsecKeyId: 'key-1',
        permissions,
      });

    beforeEach(() => registerPendingSecret.mockReset());

    it.each([[undefined], [[]], [[{ method: 'sign_event', kind: 1 }]]])(
      'keeps the chosen permissions %j as they are',
      async (permissions) => {
        await generate(permissions);
        expect(registerPendingSecret.mock.calls[0]?.[2].permissions).toEqual(permissions);
      },
    );

    it('answers 400 to an invalid list instead of granting the defaults', async () => {
      await expect(generate([{ method: 'unknown' }])).rejects.toThrow(BadRequestException);
      expect(registerPendingSecret).not.toHaveBeenCalled();
    });
  });

  describe('testRelay', () => {
    const url = 'wss://relay.example.com';
    const req = { user: { sub: 'user-1' } } as never;
    const secretKey = generateSecretKey();
    const test = vi.fn();
    const findFirst = vi.fn();
    const controller = new BunkerController(
      {} as never,
      { test } as never,
      {} as never,
      { getDecryptedNsec: vi.fn().mockResolvedValue(bytesToHex(secretKey)) } as never,
      { nsecKey: { findFirst } } as never,
      [],
    );

    beforeEach(() => {
      test.mockReset();
      findFirst.mockReset();
    });

    it('tests as the requested key, looked up among the keys of the user', async () => {
      findFirst.mockResolvedValue({ id: 'key-1' });
      await controller.testRelay(req, { url, nsecKeyId: 'key-1' });
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'user-1', id: 'key-1' } }),
      );
      expect(test).toHaveBeenCalledWith(url, secretKey);
    });

    it.each(['unknown', { not: '' }])('answers 404 for key id %j', async (nsecKeyId) => {
      findFirst.mockResolvedValue(null);
      await expect(
        controller.testRelay(req, { url, nsecKeyId: nsecKeyId as string }),
      ).rejects.toThrow(NotFoundException);
      expect(test).not.toHaveBeenCalled();
    });

    it('tests with a throwaway key when the user has none', async () => {
      findFirst.mockResolvedValue(null);
      await controller.testRelay(req, { url });
      expect(test).toHaveBeenCalledWith(url, expect.any(Uint8Array));
    });
  });
});
