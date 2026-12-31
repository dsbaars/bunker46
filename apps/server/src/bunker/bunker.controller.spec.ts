import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey } from 'nostr-tools/pure';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BunkerController } from './bunker.controller.js';

describe('BunkerController', () => {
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
