import type { PermissionDescriptor } from '@bunker46/shared-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EncryptionService } from '../src/common/crypto/encryption.service.js';
import { ConnectionsService } from '../src/connections/connections.service.js';
import type { EventsService } from '../src/events/events.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const RUN = process.env['RUN_DB_TESTS'] === '1';

/**
 * Two saves of the same connection's permissions that overlap. Opt-in with RUN_DB_TESTS=1, see
 * audit-retention.int.spec.ts.
 */
describe.skipIf(!RUN)('concurrent permission saves (DB integration)', () => {
  let prisma: PrismaService;
  let service: ConnectionsService;
  let connectionId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
    service = new ConnectionsService(prisma, {} as EncryptionService, {} as EventsService);
  });
  afterAll(async () => {
    if (!prisma) return;
    // A server started on this database would fail on the fake key.
    await prisma.user.deleteMany();
    await prisma.onModuleDestroy();
  });

  beforeEach(async () => {
    // Clean slate. Order matters for the non-cascade FKs.
    await prisma.signingLog.deleteMany();
    await prisma.bunkerConnection.deleteMany();
    await prisma.nsecKey.deleteMany();
    await prisma.user.deleteMany();

    const user = await prisma.user.create({ data: { username: 'saves', passwordHash: 'x' } });
    const nsecKey = await prisma.nsecKey.create({
      data: { userId: user.id, publicKey: 'pk', encryptedNsec: 'enc' },
    });
    const connection = await prisma.bunkerConnection.create({
      data: { userId: user.id, nsecKeyId: nsecKey.id, clientPubkey: 'client' },
    });
    connectionId = connection.id;
    await service.setPermissions(connectionId, [
      { method: 'nip44_decrypt' },
      { method: 'nip44_encrypt' },
      { method: 'sign_event', kind: 1 },
    ]);
  });

  /** Wait until this many queries are waiting for a lock. */
  async function waitForBlocked(count: number) {
    await vi.waitFor(
      async () => {
        const rows = await prisma.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        expect(Number(rows[0]?.n)).toBe(count);
      },
      { timeout: 5000, interval: 20 },
    );
  }

  /**
   * Save only nip04_decrypt, and run `during` while that save is halfway: it has removed the old
   * grants and waits to insert the new one, because another transaction has inserted the same
   * permission. That transaction is rolled back afterwards, which lets the save finish.
   */
  async function duringSave(during: () => Promise<void>) {
    const rollback = new Error('rollback');
    let save: Promise<void> | undefined;
    await prisma
      .$transaction(
        async (tx) => {
          await tx.connectionPermission.create({
            data: { connectionId, method: 'nip04_decrypt', allowed: false },
          });
          save = service.setPermissions(connectionId, [{ method: 'nip04_decrypt' }]);
          await waitForBlocked(1);
          await during();
          throw rollback;
        },
        { timeout: 15_000 },
      )
      .catch((err: unknown) => {
        if (err !== rollback) throw err;
      });
    await save;
  }

  it.each<{ name: string; last: PermissionDescriptor[] }>([
    { name: 'an empty list', last: [] },
    {
      name: 'another list',
      last: [{ method: 'nip44_encrypt' }, { method: 'sign_event', kind: 7 }],
    },
  ])('the last save wins: $name', async ({ last }) => {
    let lastSave: Promise<void> | undefined;
    await duringSave(async () => {
      lastSave = service.setPermissions(connectionId, last);
      await waitForBlocked(2);
    });
    await lastSave;

    const granted = await service.getPermissions(connectionId);
    expect(granted).toHaveLength(last.length);
    expect(granted).toEqual(expect.arrayContaining(last));
  });

  it('a save does not hold up a request the client sends meanwhile', async () => {
    await duringSave(async () => {
      await expect(
        service.requestPermissions(connectionId, [{ method: 'sign_event', kind: 7 }]),
      ).resolves.toBe(1);
    });

    await expect(service.getPermissions(connectionId)).resolves.toEqual([
      { method: 'nip04_decrypt', kind: undefined },
    ]);
  });
});
