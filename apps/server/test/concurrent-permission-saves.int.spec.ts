import type { PermissionDescriptor } from '@bunker46/shared-types';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EncryptionService } from '../src/common/crypto/encryption.service.js';
import { ConnectionsService } from '../src/connections/connections.service.js';
import type { EventsService } from '../src/events/events.service.js';
import type { Prisma } from '@/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const RUN = process.env['RUN_DB_TESTS'] === '1';

/**
 * Two changes of the same connection's permissions that overlap. Opt-in with RUN_DB_TESTS=1, see
 * audit-retention.int.spec.ts.
 */
describe.skipIf(!RUN)('concurrent permission saves (DB integration)', () => {
  let prisma: PrismaService;
  let service: ConnectionsService;
  let userId: string;
  let connectionId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
    service = new ConnectionsService(
      prisma,
      {} as EncryptionService,
      {
        publishUserActivity: async () => {},
      } as unknown as EventsService,
    );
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
    userId = user.id;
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
   * Run `during` while `change` is halfway: it waits for what `hold` did in another transaction. That
   * transaction is rolled back afterwards, which lets the change finish.
   */
  async function halfway(
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
    change: () => Promise<void>,
    during: () => Promise<void>,
  ) {
    const rollback = new Error('rollback');
    let changed: Promise<void> | undefined;
    await prisma
      .$transaction(
        async (tx) => {
          await hold(tx);
          changed = change();
          await waitForBlocked(1);
          await during();
          throw rollback;
        },
        { timeout: 15_000 },
      )
      .catch((err: unknown) => {
        if (err !== rollback) throw err;
      });
    await changed;
  }

  /** The save has removed the old grants and waits to insert nip04_decrypt. */
  const duringSave = (during: () => Promise<void>, onSaved = () => {}) =>
    halfway(
      (tx) =>
        tx.connectionPermission.create({
          data: { connectionId, method: 'nip04_decrypt', allowed: false },
        }),
      () => service.setPermissions(connectionId, [{ method: 'nip04_decrypt' }]).then(onSaved),
      during,
    );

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

  it('"Revoke all" also revokes what an approval that began earlier is granting', async () => {
    const requests: PermissionDescriptor[] = [
      { method: 'nip04_encrypt' },
      { method: 'nip04_decrypt' },
    ];
    await service.requestPermissions(connectionId, requests);

    let revoke: Promise<void> | undefined;
    await halfway(
      // The approval has granted the first request and waits to grant the second.
      (tx) => tx.$queryRaw`
        SELECT id FROM connection_permissions
        WHERE connection_id = ${connectionId} AND method = 'nip04_decrypt' FOR UPDATE`,
      () => service.approveRequests(connectionId, userId, requests),
      async () => {
        revoke = service.setPermissions(connectionId, []);
        // Without the lock it does not wait, but is done at once.
        await Promise.race([revoke, waitForBlocked(2).catch(() => {})]);
      },
    );
    await revoke;

    await expect(service.getPermissions(connectionId)).resolves.toEqual([]);
  });

  it('an approval during a save is done after it, not before', async () => {
    await service.requestPermissions(connectionId, [{ method: 'nip04_encrypt' }]);

    const done: string[] = [];
    let approval: Promise<unknown> | undefined;
    await duringSave(
      async () => {
        approval = service
          .approveRequests(connectionId, userId, [{ method: 'nip04_encrypt' }])
          .then(() => done.push('approval'));
        await Promise.race([approval, waitForBlocked(2).catch(() => {})]);
      },
      () => void done.push('save'),
    );
    await approval;

    expect(done).toEqual(['save', 'approval']);
    const granted = await service.getPermissions(connectionId);
    expect(granted.map((p) => p.method).sort()).toEqual(['nip04_decrypt', 'nip04_encrypt']);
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
