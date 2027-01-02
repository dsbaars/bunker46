import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { withCode } from '../common/with-code.js';
import { ConnectionsService } from './connections.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { EncryptionService } from '../common/crypto/encryption.service.js';
import type { EventsService } from '../events/events.service.js';

describe('ConnectionsService', () => {
  let service: ConnectionsService;
  let prisma: Partial<PrismaService>;
  let encryption: Partial<EncryptionService>;
  let eventsService: Partial<EventsService>;

  beforeEach(() => {
    prisma = {
      nsecKey: {
        create: vi.fn().mockResolvedValue({ id: 'key-1', publicKey: 'pub', label: 'My Key' }),
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn().mockResolvedValue(null),
        delete: vi.fn().mockResolvedValue(undefined),
      },
      bunkerConnection: {
        create: vi.fn().mockResolvedValue({ id: 'conn-1', status: 'PENDING' }),
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi
          .fn()
          .mockResolvedValue({ id: 'conn-1', status: 'PENDING', permissions: [] }),
        findFirst: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockResolvedValue({}),
        delete: vi.fn().mockResolvedValue(undefined),
        count: vi.fn().mockResolvedValue(0),
      },
      connectionPermission: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      $queryRaw: vi.fn().mockResolvedValue([]) as never,
      // In the array form, the operations were already created by the caller.
      $transaction: vi.fn((arg: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
        typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
      ) as never,
    };
    encryption = {
      encrypt: vi.fn().mockReturnValue('encrypted'),
      decrypt: vi.fn().mockReturnValue('nsec-hex'),
    };
    eventsService = { publishUserActivity: vi.fn().mockResolvedValue(undefined) };
    service = new ConnectionsService(
      prisma as PrismaService,
      encryption as EncryptionService,
      eventsService as EventsService,
    );
  });

  describe('addNsecKey', () => {
    // Secret key 1 maps to the x coordinate of the secp256k1 generator point.
    const nsecHex = '1'.padStart(64, '0');
    const publicKey = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

    it('should encrypt and create a valid key pair', async () => {
      const result = await service.addNsecKey('user-1', nsecHex, publicKey, 'Label');
      expect(encryption.encrypt).toHaveBeenCalledWith(nsecHex);
      expect(prisma.nsecKey?.create).toHaveBeenCalledWith({
        data: { userId: 'user-1', publicKey, encryptedNsec: 'encrypted', label: 'Label' },
      });
      expect(result).toMatchObject({ id: 'key-1', publicKey: 'pub' });
    });

    it('should store an uppercase secret key in lowercase', async () => {
      const secretKey = generateSecretKey();
      const hex = bytesToHex(secretKey);
      await service.addNsecKey('user-1', hex.toUpperCase(), getPublicKey(secretKey), 'Label');
      expect(encryption.encrypt).toHaveBeenCalledWith(hex);
    });

    it('should accept an uppercase public key and store it in lowercase', async () => {
      await service.addNsecKey('user-1', nsecHex, publicKey.toUpperCase(), 'Label');
      expect(prisma.nsecKey?.create).toHaveBeenCalledWith({
        data: { userId: 'user-1', publicKey, encryptedNsec: 'encrypted', label: 'Label' },
      });
    });

    it.each([
      ['a public key of another secret key', getPublicKey(generateSecretKey())],
      ['a missing public key', undefined],
      ['a public key that is not a string', 1],
    ])('should reject %s', async (_name, otherPublicKey) => {
      await expect(service.addNsecKey('user-1', nsecHex, otherPublicKey, 'Label')).rejects.toThrow(
        withCode(new BadRequestException('publicKey does not match nsecHex'), 'KEY_INVALID'),
      );
      expect(encryption.encrypt).not.toHaveBeenCalled();
      expect(prisma.nsecKey?.create).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', undefined],
      ['not a string', 1],
      ['empty', ''],
      ['too short', nsecHex.slice(1)],
      ['too long', `${nsecHex}0`],
      ['followed by a newline', `${nsecHex}\n`],
      ['not hex', 'z'.repeat(64)],
      ['zero', '0'.repeat(64)],
      ['the curve order', 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'],
    ])('should reject a secret key that is %s', async (_name, badNsecHex) => {
      await expect(service.addNsecKey('user-1', badNsecHex, publicKey, 'Label')).rejects.toThrow(
        BadRequestException,
      );
      expect(encryption.encrypt).not.toHaveBeenCalled();
      expect(prisma.nsecKey?.create).not.toHaveBeenCalled();
    });
  });

  describe('getDecryptedNsec', () => {
    it('should throw ForbiddenException when key not found or wrong user', async () => {
      await expect(service.getDecryptedNsec('key-1', 'user-1')).rejects.toThrow(ForbiddenException);
    });

    it('should return decrypted nsec when key belongs to user', async () => {
      vi.mocked(prisma.nsecKey!.findUnique!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
        encryptedNsec: 'enc',
      } as never);
      const result = await service.getDecryptedNsec('key-1', 'user-1');
      expect(result).toBe('nsec-hex');
      expect(encryption.decrypt).toHaveBeenCalledWith('enc');
    });

    it('should throw when key belongs to different user', async () => {
      vi.mocked(prisma.nsecKey!.findUnique!).mockResolvedValue({
        id: 'key-1',
        userId: 'other-user',
        encryptedNsec: 'enc',
      } as never);
      await expect(service.getDecryptedNsec('key-1', 'user-1')).rejects.toThrow(ForbiddenException);
    });
  });

  describe('createConnection', () => {
    it('should create connection, seed default permissions and publish activity', async () => {
      vi.mocked(prisma.nsecKey!.findFirst!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
      } as never);

      await service.createConnection('user-1', 'key-1', 'client-pub', { name: 'App' });

      // C1: ownership of the nsec key is verified, scoped by the authenticated userId.
      expect(prisma.nsecKey?.findFirst).toHaveBeenCalledWith({
        where: { id: 'key-1', userId: 'user-1' },
      });
      expect(prisma.bunkerConnection?.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-1',
            nsecKeyId: 'key-1',
            clientPubkey: 'client-pub',
            name: 'App',
            status: 'PENDING',
          }),
        }),
      );
      // H2: a conservative default permission set is seeded so the connection is not fail-open.
      const seedArg = vi.mocked(prisma.connectionPermission!.createMany!).mock.calls[0]?.[0] as {
        data: Array<{ connectionId: string; method: string; kind: number | null }>;
      };
      expect(seedArg.data.length).toBeGreaterThan(0);
      expect(seedArg.data.every((p) => p.connectionId === 'conn-1')).toBe(true);
      expect(seedArg.data.every((p) => p.method === 'sign_event')).toBe(true);
      expect(seedArg.data.map((p) => p.kind)).toEqual(expect.arrayContaining([0, 1, 3, 4, 7]));
      expect(eventsService.publishUserActivity).toHaveBeenCalledWith('user-1');
    });

    it('seeds the operator-chosen permissions (granted) instead of the defaults when provided', async () => {
      vi.mocked(prisma.nsecKey!.findFirst!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
      } as never);

      // Operator picked these while generating the bunker:// URI (operator-authoritative seed).
      await service.createConnection('user-1', 'key-1', 'client-pub', { name: 'App' }, [
        { method: 'sign_event', kind: 30078 },
        { method: 'nip44_decrypt' },
      ]);

      const seedArg = vi.mocked(prisma.connectionPermission!.createMany!).mock.calls[0]?.[0] as {
        data: Array<{
          connectionId: string;
          method: string;
          kind: number | null;
          allowed: boolean;
        }>;
      };
      expect(seedArg.data).toEqual([
        { connectionId: 'conn-1', method: 'sign_event', kind: 30078, allowed: true },
        { connectionId: 'conn-1', method: 'nip44_decrypt', kind: null, allowed: true },
      ]);
      // A request the client recorded before the seed becomes the grant.
      expect(prisma.connectionPermission?.updateMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: false,
          OR: [
            { method: 'sign_event', kind: 30078 },
            { method: 'nip44_decrypt', kind: null },
          ],
        },
        data: { allowed: true },
      });
    });

    it('seeds a repeated permission once', async () => {
      vi.mocked(prisma.nsecKey!.findFirst!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
      } as never);

      // The web interface sends no repeats, but an API call can.
      await service.createConnection('user-1', 'key-1', 'client-pub', { name: 'App' }, [
        { method: 'nip44_decrypt' },
        { method: 'sign_event', kind: 1 },
        { method: 'nip44_decrypt' },
        { method: 'sign_event', kind: 1 },
      ]);

      const seedArg = vi.mocked(prisma.connectionPermission!.createMany!).mock.calls[0]?.[0] as {
        data: Array<{ method: string; kind: number | null }>;
      };
      expect(seedArg.data.map((p) => [p.method, p.kind])).toEqual([
        ['nip44_decrypt', null],
        ['sign_event', 1],
      ]);
    });

    it('grants nothing when the operator-chosen list is empty', async () => {
      vi.mocked(prisma.nsecKey!.findFirst!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
      } as never);

      await service.createConnection('user-1', 'key-1', 'client-pub', { name: 'App' }, []);

      expect(prisma.bunkerConnection?.create).toHaveBeenCalled();
      expect(prisma.connectionPermission?.createMany).not.toHaveBeenCalled();
      expect(prisma.connectionPermission?.updateMany).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when the nsec key does not belong to the user (C1)', async () => {
      // findFirst scoped by { id, userId } returns null for a foreign or non-existent key.
      vi.mocked(prisma.nsecKey!.findFirst!).mockResolvedValue(null as never);

      await expect(
        service.createConnection('attacker', 'victim-key', 'client-pub', { name: 'Evil' }),
      ).rejects.toThrow(NotFoundException);

      // The connection is never created and no key is bound.
      expect(prisma.bunkerConnection?.create).not.toHaveBeenCalled();
      expect(prisma.connectionPermission?.createMany).not.toHaveBeenCalled();
    });
  });

  describe('findByClientAndSigner', () => {
    const identity = { clientPubkey: 'client-pub', nsecKey: { publicKey: 'signer-pub' } };

    it('returns a usable connection without looking for revoked matches', async () => {
      const active = { id: 'active', status: 'ACTIVE' };
      const find = vi.mocked(prisma.bunkerConnection!.findFirst);
      find.mockResolvedValueOnce(active as never);

      await expect(service.findByClientAndSigner('client-pub', 'signer-pub')).resolves.toEqual(
        active,
      );
      expect(find).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ where: { ...identity, status: { in: ['ACTIVE', 'PENDING'] } } }),
      );
    });

    it('returns a revoked match only after looking for a usable connection', async () => {
      const revoked = { id: 'revoked', status: 'REVOKED' };
      const find = vi.mocked(prisma.bunkerConnection!.findFirst);
      find.mockResolvedValueOnce(null).mockResolvedValueOnce(revoked as never);

      await expect(service.findByClientAndSigner('client-pub', 'signer-pub')).resolves.toEqual(
        revoked,
      );
      expect(find).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ where: { ...identity, status: { in: ['REVOKED'] } } }),
      );
    });
  });

  describe('getConnection', () => {
    it('should throw NotFoundException when connection not found', async () => {
      await expect(service.getConnection('conn-1', 'user-1')).rejects.toThrow(NotFoundException);
    });

    it('should throw when connection belongs to different user', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'other',
      } as never);
      await expect(service.getConnection('conn-1', 'user-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('toggleLogging', () => {
    it('should throw when connection not found', async () => {
      await expect(service.toggleLogging('conn-1', 'user-1', true)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should update logging when connection belongs to user', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-1',
      } as never);
      await service.toggleLogging('conn-1', 'user-1', true);
      expect(prisma.bunkerConnection?.update).toHaveBeenCalledWith({
        where: { id: 'conn-1' },
        data: { loggingEnabled: true },
      });
    });
  });

  describe('deleteConnection', () => {
    it('should throw when connection not found', async () => {
      await expect(service.deleteConnection('conn-1', 'user-1')).rejects.toThrow(NotFoundException);
    });

    it('should delete when connection belongs to user', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-1',
      } as never);
      await service.deleteConnection('conn-1', 'user-1');
      expect(prisma.bunkerConnection?.delete).toHaveBeenCalledWith({ where: { id: 'conn-1' } });
    });
  });

  describe('setRelays', () => {
    it('refuses to change a connection of another user', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-2',
      } as never);
      await expect(service.setRelays('conn-1', 'user-1', [])).rejects.toThrow(NotFoundException);
      expect(prisma.bunkerConnection!.update).not.toHaveBeenCalled();
    });

    it('replaces the relays of an own connection', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-1',
      } as never);
      await service.setRelays('conn-1', 'user-1', ['wss://a.example']);
      expect(prisma.bunkerConnection!.update).toHaveBeenCalledWith({
        where: { id: 'conn-1' },
        data: { relays: ['wss://a.example'] },
      });
    });
  });

  describe('deleteNsecKey', () => {
    it('should throw NotFoundException when key not found', async () => {
      await expect(service.deleteNsecKey('key-1', 'user-1')).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException when key has connections', async () => {
      vi.mocked(prisma.nsecKey!.findUnique!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
      } as never);
      vi.mocked(prisma.bunkerConnection!.count!).mockResolvedValue(1);
      await expect(service.deleteNsecKey('key-1', 'user-1')).rejects.toThrow(ForbiddenException);
    });

    it('should delete key when no connections', async () => {
      vi.mocked(prisma.nsecKey!.findUnique!).mockResolvedValue({
        id: 'key-1',
        userId: 'user-1',
      } as never);
      vi.mocked(prisma.bunkerConnection!.count!).mockResolvedValue(0);
      await service.deleteNsecKey('key-1', 'user-1');
      expect(prisma.nsecKey?.delete).toHaveBeenCalledWith({ where: { id: 'key-1' } });
    });
  });

  describe('setPermissions', () => {
    it('replaces granted permissions while preserving pending requests', async () => {
      await service.setPermissions('conn-1', [
        { method: 'sign_event', kind: 1 },
        { method: 'ping' },
      ]);
      // Only granted rows are cleared; pending rows survive.
      expect(prisma.connectionPermission?.deleteMany).toHaveBeenCalledWith({
        where: { connectionId: 'conn-1', allowed: true },
      });
      // Pending rows for the now-granted method/kinds are dropped to avoid a unique conflict.
      expect(prisma.connectionPermission?.deleteMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: false,
          OR: [
            { method: 'sign_event', kind: 1 },
            { method: 'ping', kind: null },
          ],
        },
      });
      expect(prisma.connectionPermission?.createMany).toHaveBeenCalledWith({
        data: [
          { connectionId: 'conn-1', method: 'sign_event', kind: 1, allowed: true },
          { connectionId: 'conn-1', method: 'ping', kind: null, allowed: true },
        ],
        skipDuplicates: true,
      });
      // A request that arrived in the meantime becomes the grant.
      expect(prisma.connectionPermission?.updateMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: false,
          OR: [
            { method: 'sign_event', kind: 1 },
            { method: 'ping', kind: null },
          ],
        },
        data: { allowed: true },
      });
      // The lock and all four steps run in one transaction, the lock first.
      const ops = vi.mocked(prisma.$transaction!).mock.calls[0]?.[0] as unknown as unknown[];
      expect(ops).toHaveLength(5);
      expect(ops[0]).toBe(vi.mocked(prisma.$queryRaw!).mock.results[0]?.value);
    });

    it('only clears the grants for an empty list, also after taking the lock', async () => {
      await service.setPermissions('conn-1', []);
      expect(prisma.connectionPermission?.deleteMany).toHaveBeenCalledTimes(1);
      expect(prisma.connectionPermission?.deleteMany).toHaveBeenCalledWith({
        where: { connectionId: 'conn-1', allowed: true },
      });
      const ops = vi.mocked(prisma.$transaction!).mock.calls[0]?.[0] as unknown as unknown[];
      expect(ops).toHaveLength(2);
      expect(ops[0]).toBe(vi.mocked(prisma.$queryRaw!).mock.results[0]?.value);
      expect(prisma.connectionPermission?.createMany).not.toHaveBeenCalled();
    });

    it('stores a repeated method/kind once', async () => {
      await service.setPermissions('conn-1', [
        { method: 'nip44_encrypt' },
        { method: 'nip44_encrypt' },
        { method: 'sign_event', kind: 1 },
        { method: 'sign_event', kind: 1 },
      ]);
      expect(prisma.connectionPermission?.createMany).toHaveBeenCalledWith({
        data: [
          { connectionId: 'conn-1', method: 'nip44_encrypt', kind: null, allowed: true },
          { connectionId: 'conn-1', method: 'sign_event', kind: 1, allowed: true },
        ],
        skipDuplicates: true,
      });
    });
  });

  describe('requestPermissions', () => {
    it('records requested permissions as PENDING (allowed=false), skipping duplicates', async () => {
      await service.requestPermissions('conn-1', [
        { method: 'sign_event', kind: 1 },
        { method: 'nip44_decrypt' },
      ]);
      expect(prisma.connectionPermission?.createMany).toHaveBeenCalledWith({
        data: [
          { connectionId: 'conn-1', method: 'sign_event', kind: 1, allowed: false },
          { connectionId: 'conn-1', method: 'nip44_decrypt', kind: null, allowed: false },
        ],
        skipDuplicates: true,
      });
    });

    it('is a no-op for an empty request', async () => {
      await service.requestPermissions('conn-1', []);
      expect(prisma.connectionPermission?.createMany).not.toHaveBeenCalled();
    });

    it('skips what the connection already has, also without a kind', async () => {
      // In a database made with db:push the unique index still treats two NULL kinds as different,
      // so skipDuplicates cannot catch these there.
      vi.mocked(prisma.connectionPermission!.findMany!).mockResolvedValue([
        { method: 'nip44_encrypt', kind: null },
        { method: 'sign_event', kind: 1 },
      ] as never);
      await service.requestPermissions('conn-1', [
        { method: 'nip44_encrypt' },
        { method: 'sign_event', kind: 1 },
        { method: 'sign_event', kind: 7 },
        { method: 'nip44_decrypt' },
        { method: 'nip44_decrypt' },
      ]);
      expect(prisma.connectionPermission?.createMany).toHaveBeenCalledWith({
        data: [
          { connectionId: 'conn-1', method: 'sign_event', kind: 7, allowed: false },
          { connectionId: 'conn-1', method: 'nip44_decrypt', kind: null, allowed: false },
        ],
        skipDuplicates: true,
      });
    });

    it('records nothing when everything requested is already there', async () => {
      vi.mocked(prisma.connectionPermission!.findMany!).mockResolvedValue([
        { method: 'nip44_encrypt', kind: null },
      ] as never);
      await expect(
        service.requestPermissions('conn-1', [{ method: 'nip44_encrypt' }]),
      ).resolves.toBe(0);
      expect(prisma.connectionPermission?.createMany).not.toHaveBeenCalled();
    });

    it('returns how many requests the database recorded', async () => {
      vi.mocked(prisma.connectionPermission!.createMany!).mockResolvedValue({ count: 1 });
      await expect(
        service.requestPermissions('conn-1', [{ method: 'nip44_decrypt' }]),
      ).resolves.toBe(1);
    });
  });

  describe('approveRequests', () => {
    it('throws when the connection does not belong to the user', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'other',
      } as never);
      await expect(
        service.approveRequests('conn-1', 'user-1', [{ method: 'nip44_decrypt' }]),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.connectionPermission?.updateMany).not.toHaveBeenCalled();
    });

    it('approves only the given requests', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-1',
      } as never);
      await service.approveRequests('conn-1', 'user-1', [{ method: 'nip44_decrypt' }]);
      expect(prisma.connectionPermission?.updateMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: false,
          OR: [{ method: 'nip44_decrypt', kind: null }],
        },
        data: { allowed: true },
      });
      expect(prisma.connectionPermission?.deleteMany).not.toHaveBeenCalled();
      // In one transaction, after taking the lock.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalledBefore(
        vi.mocked(prisma.connectionPermission!.findMany!),
      );
    });

    it('only removes a request for something that is already granted', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-1',
      } as never);
      vi.mocked(prisma.connectionPermission!.findMany!).mockResolvedValue([
        { method: 'nip44_encrypt', kind: null },
      ] as never);
      await service.approveRequests('conn-1', 'user-1', [
        { method: 'nip44_encrypt' },
        { method: 'nip44_decrypt' },
      ]);
      expect(prisma.connectionPermission?.findMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: true,
          OR: [
            { method: 'nip44_encrypt', kind: null },
            { method: 'nip44_decrypt', kind: null },
          ],
        },
        select: { method: true, kind: true },
      });
      expect(prisma.connectionPermission?.deleteMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: false,
          OR: [{ method: 'nip44_encrypt', kind: null }],
        },
      });
      // What is left to approve (here nip44_decrypt) still becomes a grant; the already-granted
      // request is gone by then, so it cannot become a second grant.
      expect(prisma.connectionPermission?.updateMany).toHaveBeenCalledWith({
        where: {
          connectionId: 'conn-1',
          allowed: false,
          OR: [
            { method: 'nip44_encrypt', kind: null },
            { method: 'nip44_decrypt', kind: null },
          ],
        },
        data: { allowed: true },
      });
    });
  });

  describe('denyRequests', () => {
    it('throws when the connection does not belong to the user', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'other',
      } as never);
      await expect(service.denyRequests('conn-1', 'user-1')).rejects.toThrow(NotFoundException);
      expect(prisma.connectionPermission?.deleteMany).not.toHaveBeenCalled();
    });

    it('deletes pending requests for the owner', async () => {
      vi.mocked(prisma.bunkerConnection!.findUnique!).mockResolvedValue({
        id: 'conn-1',
        userId: 'user-1',
      } as never);
      await service.denyRequests('conn-1', 'user-1');
      expect(prisma.connectionPermission?.deleteMany).toHaveBeenCalledWith({
        where: { connectionId: 'conn-1', allowed: false },
      });
    });
  });

  describe('getPermissions', () => {
    it('should return mapped permissions', async () => {
      vi.mocked(prisma.connectionPermission!.findMany!).mockResolvedValue([
        { method: 'ping', kind: null },
        { method: 'sign_event', kind: 1 },
      ] as never);
      const result = await service.getPermissions('conn-1');
      expect(result).toEqual([{ method: 'ping' }, { method: 'sign_event', kind: 1 }]);
    });
  });

  describe('touchActivity', () => {
    it('should update lastActivity', async () => {
      await service.touchActivity('conn-1');
      expect(prisma.bunkerConnection?.update).toHaveBeenCalledWith({
        where: { id: 'conn-1' },
        data: { lastActivity: expect.any(Date) },
      });
    });
  });
});
