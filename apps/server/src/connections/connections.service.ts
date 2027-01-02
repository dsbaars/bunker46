import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { hexToBytes } from '@noble/hashes/utils.js';
import { getPublicKey } from 'nostr-tools/pure';
import { withCode } from '../common/with-code.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EncryptionService } from '../common/crypto/encryption.service.js';
import { EventsService } from '../events/events.service.js';
import type {
  ConnectionStatus as PrismaConnectionStatus,
  Prisma,
} from '@/generated/prisma/client.js';
import { DEFAULT_CONNECTION_PERMISSIONS, type PermissionDescriptor } from '@bunker46/shared-types';

/**
 * Validate an untrusted secret key and derive its public key. Throws a 400 when `nsecHex` is not 64
 * hex characters or not a valid secp256k1 secret key (zero, or not below the curve order).
 */
function parseSecretKey(nsecHex: unknown): { nsecHex: string; publicKey: string } {
  if (typeof nsecHex !== 'string' || !/^[0-9a-f]{64}$/i.test(nsecHex)) {
    throw withCode(new BadRequestException('nsecHex must be 64 hex characters'), 'KEY_INVALID');
  }
  const normalized = nsecHex.toLowerCase();
  try {
    return { nsecHex: normalized, publicKey: getPublicKey(hexToBytes(normalized)) };
  } catch {
    throw withCode(new BadRequestException('nsecHex is not a valid secret key'), 'KEY_INVALID');
  }
}

@Injectable()
export class ConnectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly eventsService: EventsService,
  ) {}

  /**
   * Store a key pair. The public key is derived from the secret key, never taken from the client:
   * bunker listeners are keyed by public key alone, so a key stored under someone else's public key
   * would disturb that key's listener.
   */
  async addNsecKey(userId: string, nsecHex: unknown, publicKey: unknown, label: string) {
    const key = parseSecretKey(nsecHex);
    if (typeof publicKey !== 'string' || publicKey.toLowerCase() !== key.publicKey) {
      throw withCode(new BadRequestException('publicKey does not match nsecHex'), 'KEY_INVALID');
    }
    const encryptedNsec = this.encryption.encrypt(key.nsecHex);
    return this.prisma.nsecKey.create({
      data: { userId, publicKey: key.publicKey, encryptedNsec, label },
    });
  }

  async getNsecKeys(userId: string) {
    return this.prisma.nsecKey.findMany({
      where: { userId },
      select: { id: true, publicKey: true, label: true, createdAt: true },
    });
  }

  async getDecryptedNsec(nsecKeyId: string, userId: string): Promise<string> {
    const key = await this.prisma.nsecKey.findUnique({ where: { id: nsecKeyId } });
    if (!key || key.userId !== userId) throw new ForbiddenException('Not your key');
    return this.encryption.decrypt(key.encryptedNsec);
  }

  async createConnection(
    userId: string,
    nsecKeyId: string,
    clientPubkey: string,
    data: {
      name?: string;
      logoUrl?: string;
      relays?: string[];
      secret?: string;
      remotePubkey?: string;
    },
    /**
     * Operator-chosen permission seed (granted). When the operator picks permissions while generating
     * a bunker:// URI or importing a nostrconnect:// URI, those are the authoritative grants. An empty
     * list grants nothing; only an omitted one falls back to DEFAULT_CONNECTION_PERMISSIONS.
     */
    seedPermissions?: PermissionDescriptor[],
  ) {
    // Authorization (C1): bind a connection only to an nsec key the caller actually owns. Without
    // this, an authenticated user could create a connection referencing another user's nsecKeyId and
    // have the bunker sign/decrypt with the victim's private key. Scope the lookup by userId so a
    // foreign or non-existent key is indistinguishable.
    const key = await this.prisma.nsecKey.findFirst({ where: { id: nsecKeyId, userId } });
    if (!key) throw withCode(new NotFoundException('Key not found'), 'KEY_NOT_FOUND');

    const conn = await this.prisma.bunkerConnection.create({
      data: {
        userId,
        nsecKeyId,
        clientPubkey,
        name: data.name ?? 'Unnamed Connection',
        logoUrl: data.logoUrl,
        relays: data.relays ?? [],
        secret: data.secret,
        remotePubkey: data.remotePubkey,
        status: 'PENDING',
      },
    });

    // Seed the granted permissions: the operator's explicit choice, even when that is nothing, or
    // else a conservative default set. The RPC handler denies everything that is not granted here.
    const seed = uniquePermissions(seedPermissions ?? DEFAULT_CONNECTION_PERMISSIONS);
    if (seed.length > 0) {
      const match = seed.map((p) => ({ method: p.method, kind: p.kind ?? null }));
      await this.prisma.connectionPermission.createMany({
        data: match.map((m) => ({ ...m, connectionId: conn.id, allowed: true })),
        skipDuplicates: true,
      });
      // A client that connected between creating the connection and this seed may already have
      // recorded a seeded permission as pending; skipDuplicates then skipped it, so grant that row.
      await this.prisma.connectionPermission.updateMany({
        where: { connectionId: conn.id, allowed: false, OR: match },
        data: { allowed: true },
      });
    }

    await this.eventsService.publishUserActivity(userId);

    return this.prisma.bunkerConnection.findUniqueOrThrow({
      where: { id: conn.id },
      include: { permissions: true },
    });
  }

  async listConnections(userId: string) {
    return this.prisma.bunkerConnection.findMany({
      where: { userId },
      include: {
        permissions: true,
        nsecKey: { select: { publicKey: true, label: true } },
        _count: { select: { logs: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async getConnection(connectionId: string, userId: string) {
    const conn = await this.prisma.bunkerConnection.findUnique({
      where: { id: connectionId },
      include: {
        permissions: true,
        nsecKey: { select: { publicKey: true, label: true } },
        logs: { take: 20, orderBy: { createdAt: 'desc' } },
      },
    });
    if (!conn || conn.userId !== userId)
      throw withCode(new NotFoundException('Connection not found'), 'CONNECTION_NOT_FOUND');
    return conn;
  }

  async updateConnectionStatus(connectionId: string, status: PrismaConnectionStatus) {
    return this.prisma.bunkerConnection.update({
      where: { id: connectionId },
      data: { status },
    });
  }

  /**
   * Replace the connection's GRANTED permission set (operator-authoritative). Granted rows
   * (`allowed = true`) are what the signer actually enforces, as a whitelist under the default-deny
   * RPC handler. Pending requests (`allowed = false`) are PRESERVED, so editing the whitelist never
   * silently discards a client's outstanding permission request.
   *
   * Saves and approvals of the same connection run one after the other, so the last one wins. Without
   * the lock, a save does not see the grants that an overlapping change is storing and leaves them in
   * place, even when it revokes everything.
   */
  async setPermissions(connectionId: string, requested: PermissionDescriptor[]) {
    const match = uniquePermissions(requested).map((p) => ({
      method: p.method,
      kind: p.kind ?? null,
    }));
    const lock = lockConnection(this.prisma, connectionId);
    const clearGrants = this.prisma.connectionPermission.deleteMany({
      where: { connectionId, allowed: true },
    });
    if (match.length === 0) {
      await this.prisma.$transaction([lock, clearGrants]);
      return;
    }
    // One transaction, so a request the client sends meanwhile never sees the connection without
    // grants (it would be denied and recorded as pending, and the insert would then fail on it).
    await this.prisma.$transaction([
      lock,
      clearGrants,
      // Drop any pending row that is now being granted, to satisfy the (connectionId, method, kind)
      // unique constraint before inserting the granted rows.
      this.prisma.connectionPermission.deleteMany({
        where: { connectionId, allowed: false, OR: match },
      }),
      this.prisma.connectionPermission.createMany({
        data: match.map((m) => ({ ...m, connectionId, allowed: true })),
        skipDuplicates: true,
      }),
      // A request recorded in the meantime made skipDuplicates skip its grant: it becomes the grant.
      this.prisma.connectionPermission.updateMany({
        where: { connectionId, allowed: false, OR: match },
        data: { allowed: true },
      }),
    ]);
  }

  /**
   * Record permissions a client requested on `connect` as PENDING (`allowed = false`) for the operator
   * to approve. Pending rows do NOT grant anything (the handler enforces only `allowed = true`), so a
   * client can never self-escalate. Rows that already exist (granted or pending) for the same
   * method/kind are skipped, so this never downgrades a granted permission and is idempotent.
   * They are looked up first, so that a database created with `db:push` (whose unique index still
   * treats two rows without a kind as different) does not record nip44_encrypt again on every
   * connect. Migrated databases also refuse such a row in the index, which covers requests that
   * arrive at the same time. Returns how many requests were recorded.
   */
  async requestPermissions(
    connectionId: string,
    requested: PermissionDescriptor[],
  ): Promise<number> {
    if (requested.length === 0) return 0;
    const existing = await this.prisma.connectionPermission.findMany({
      where: { connectionId },
      select: { method: true, kind: true },
    });
    const known = new Set(existing.map((p) => permissionKey(p)));
    const permissions = uniquePermissions(requested).filter((p) => !known.has(permissionKey(p)));
    if (permissions.length === 0) return 0;
    const { count } = await this.prisma.connectionPermission.createMany({
      data: permissions.map((p) => ({
        connectionId,
        method: p.method,
        kind: p.kind ?? null,
        allowed: false,
      })),
      skipDuplicates: true,
    });
    return count;
  }

  /**
   * Operator approves the given pending permission requests, turning them into grants. The list is
   * required: a client can add requests at any time, so "all pending" could include some that the
   * operator has never seen. Takes the same lock as setPermissions, so that revoking everything also
   * revokes what an approval that began earlier is granting.
   */
  async approveRequests(connectionId: string, userId: string, permissions: PermissionDescriptor[]) {
    const conn = await this.prisma.bunkerConnection.findUnique({ where: { id: connectionId } });
    if (!conn || conn.userId !== userId) throw new NotFoundException();
    const match = permissions.map((p) => ({ method: p.method, kind: p.kind ?? null }));
    await this.prisma.$transaction(async (tx) => {
      await lockConnection(tx, connectionId);
      // A request for something that is already granted only has to go away: turning it into a grant
      // would store the same grant twice.
      const granted = await tx.connectionPermission.findMany({
        where: { connectionId, allowed: true, OR: match },
        select: { method: true, kind: true },
      });
      if (granted.length > 0) {
        await tx.connectionPermission.deleteMany({
          where: {
            connectionId,
            allowed: false,
            OR: granted.map((p) => ({ method: p.method, kind: p.kind })),
          },
        });
      }
      await tx.connectionPermission.updateMany({
        where: { connectionId, allowed: false, OR: match },
        data: { allowed: true },
      });
    });
    await this.eventsService.publishUserActivity(userId);
  }

  /** Operator denies (deletes) pending permission requests (all, or a given subset). */
  async denyRequests(connectionId: string, userId: string, permissions?: PermissionDescriptor[]) {
    const conn = await this.prisma.bunkerConnection.findUnique({ where: { id: connectionId } });
    if (!conn || conn.userId !== userId) throw new NotFoundException();
    await this.prisma.connectionPermission.deleteMany({
      where: {
        connectionId,
        allowed: false,
        ...(permissions?.length
          ? { OR: permissions.map((p) => ({ method: p.method, kind: p.kind ?? null })) }
          : {}),
      },
    });
    await this.eventsService.publishUserActivity(userId);
  }

  async getPermissions(connectionId: string): Promise<PermissionDescriptor[]> {
    const perms = await this.prisma.connectionPermission.findMany({
      where: { connectionId, allowed: true },
    });
    return perms.map((p) => ({
      method: p.method as PermissionDescriptor['method'],
      kind: p.kind ?? undefined,
    }));
  }

  async toggleLogging(connectionId: string, userId: string, enabled: boolean) {
    const conn = await this.prisma.bunkerConnection.findUnique({ where: { id: connectionId } });
    if (!conn || conn.userId !== userId) throw new NotFoundException();
    return this.prisma.bunkerConnection.update({
      where: { id: connectionId },
      data: { loggingEnabled: enabled },
    });
  }

  async setRelays(connectionId: string, userId: string, relays: string[]) {
    const conn = await this.prisma.bunkerConnection.findUnique({ where: { id: connectionId } });
    if (!conn || conn.userId !== userId)
      throw withCode(new NotFoundException('Connection not found'), 'CONNECTION_NOT_FOUND');
    await this.prisma.bunkerConnection.update({ where: { id: connectionId }, data: { relays } });
  }

  async touchActivity(connectionId: string) {
    await this.prisma.bunkerConnection.update({
      where: { id: connectionId },
      data: { lastActivity: new Date() },
    });
  }

  async deleteConnection(connectionId: string, userId: string) {
    const conn = await this.prisma.bunkerConnection.findUnique({ where: { id: connectionId } });
    if (!conn || conn.userId !== userId) throw new NotFoundException();
    await this.prisma.bunkerConnection.delete({ where: { id: connectionId } });
  }

  async updateNsecKeyLabel(nsecKeyId: string, userId: string, label: string) {
    const key = await this.prisma.nsecKey.findUnique({ where: { id: nsecKeyId } });
    if (!key || key.userId !== userId)
      throw withCode(new NotFoundException('Key not found'), 'KEY_NOT_FOUND');
    return this.prisma.nsecKey.update({
      where: { id: nsecKeyId },
      data: { label },
      select: { id: true, publicKey: true, label: true, createdAt: true },
    });
  }

  /** Returns the public key of the deleted key. */
  async deleteNsecKey(nsecKeyId: string, userId: string): Promise<string> {
    const key = await this.prisma.nsecKey.findUnique({ where: { id: nsecKeyId } });
    if (!key || key.userId !== userId)
      throw withCode(new NotFoundException('Key not found'), 'KEY_NOT_FOUND');
    const connectionCount = await this.prisma.bunkerConnection.count({ where: { nsecKeyId } });
    if (connectionCount > 0) {
      throw withCode(
        new ForbiddenException(
          'Cannot delete key with active connections. Remove connections first.',
        ),
        'KEY_HAS_CONNECTIONS',
      );
    }
    await this.prisma.nsecKey.delete({ where: { id: nsecKeyId } });
    return key.publicKey;
  }

  /**
   * Resolve the connection for an incoming NIP-46 request by BOTH the client pubkey and the signer
   * key the request was addressed to (the relay #p tag / listener key). Binding on the signer key
   * (M1) prevents key-confusion: a client that holds connections to several of the user's keys
   * cannot have a request addressed to key A served by a connection bound to key B — which could
   * sign/decrypt with the wrong key under a different, possibly broader permission set.
   *
   * The same signer key can belong to more than one account, so there can be several matches. A REVOKED
   * connection is only returned when there is no active or pending one, so the RPC handler can tell the
   * client it was revoked. The caller MUST check the status before serving the request.
   */
  async findByClientAndSigner(clientPubkey: string, signerPubkey: string) {
    const findWithStatuses = (statuses: PrismaConnectionStatus[]) =>
      this.prisma.bunkerConnection.findFirst({
        where: {
          clientPubkey,
          status: { in: statuses },
          nsecKey: { publicKey: signerPubkey },
        },
        include: { permissions: true, nsecKey: true },
        orderBy: { createdAt: 'desc' },
      });

    return (await findWithStatuses(['ACTIVE', 'PENDING'])) ?? findWithStatuses(['REVOKED']);
  }

  async getAllConnectionsForNsecKey(nsecKeyId: string) {
    return this.prisma.bunkerConnection.findMany({
      where: { nsecKeyId, status: { in: ['ACTIVE', 'PENDING'] } },
      select: { relays: true },
    });
  }
}

/**
 * Lock the connection until the end of the transaction, so that changes to its grants run one after
 * the other. Must be the first statement: each statement sees what was committed when it started. NO
 * KEY, because a plain FOR UPDATE would also hold up the foreign key check when the client records a
 * request.
 */
function lockConnection(db: Pick<Prisma.TransactionClient, '$queryRaw'>, connectionId: string) {
  return db.$queryRaw`
    SELECT id FROM bunker_connections WHERE id = ${connectionId} FOR NO KEY UPDATE`;
}

/** Method and kind as one value; a missing kind is a value of its own, unlike NULL in the index. */
function permissionKey(p: { method: string; kind?: number | null }): string {
  return `${p.method}:${p.kind ?? '*'}`;
}

/** The list without repeated method/kind pairs, first one kept. */
function uniquePermissions(permissions: readonly PermissionDescriptor[]): PermissionDescriptor[] {
  const seen = new Set<string>();
  return permissions.filter((p) => {
    const key = permissionKey(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
