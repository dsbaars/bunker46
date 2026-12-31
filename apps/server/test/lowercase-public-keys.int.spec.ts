import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';

const RUN = process.env['RUN_DB_TESTS'] === '1';
const MIGRATION = '../prisma/migrations/20261231180000_lowercase_public_keys/migration.sql';

describe.skipIf(!RUN)('lowercase_public_keys migration (DB integration)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });
  afterAll(async () => {
    if (prisma) await prisma.onModuleDestroy();
  });

  /** Runs the migration on `[id, user, publicKey]` keys and `[id, keyId, client, status]` connections, oldest first. */
  async function migrate(keys: string[][], connections: string[][] = []) {
    const sql = await readFile(new URL(MIGRATION, import.meta.url), 'utf8');
    return prisma.$transaction(async (tx) => {
      // Temporary tables hide the real ones, which other test files use at the same time.
      for (const table of ['nsec_keys', 'bunker_connections'])
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL) ON COMMIT DROP`,
        );
      for (const [i, [id, user, publicKey]] of keys.entries())
        await tx.$executeRaw`INSERT INTO nsec_keys (id, user_id, public_key, encrypted_nsec, created_at)
          VALUES (${id}, ${user}, ${publicKey}, '', ${new Date(i * 1000)})`;
      for (const [i, [id, keyId, client, status = 'ACTIVE']] of connections.entries())
        await tx.$executeRaw`INSERT INTO bunker_connections
          (id, user_id, nsec_key_id, client_pubkey, status, created_at, updated_at)
          VALUES (${id}, 'u1', ${keyId}, ${client}, ${status}::"ConnectionStatus",
            ${new Date(i * 1000)}, now())`;
      await tx.$executeRawUnsafe(sql);
      const keyRows = await tx.$queryRaw<{ id: string; public_key: string }[]>`
        SELECT id, public_key FROM nsec_keys`;
      const connectionRows = await tx.$queryRaw<{ id: string; nsec_key_id: string }[]>`
        SELECT id, nsec_key_id FROM bunker_connections WHERE client_pubkey LIKE 'app _' OR client_pubkey = ''`;
      return {
        keys: Object.fromEntries(keyRows.map((row) => [row.id, row.public_key])),
        connections: Object.fromEntries(connectionRows.map((row) => [row.id, row.nsec_key_id])),
      };
    });
  }

  it('makes one row per user and key lowercase', async () => {
    const { keys } = await migrate([
      ['upper', 'u1', 'AB01'],
      ['lower', 'u1', 'cd02'],
      ['other user', 'u2', 'Ab01'],
      ['duplicate', 'u3', 'EF03'],
      ['already lower', 'u3', 'ef03'],
      ['oldest', 'u4', 'EF03'],
      ['newer', 'u4', 'Ef03'],
    ]);
    expect(keys).toEqual({
      upper: 'ab01',
      lower: 'cd02',
      'other user': 'ab01',
      duplicate: 'EF03',
      'already lower': 'ef03',
      oldest: 'ef03',
      newer: 'Ef03',
    });
  });

  it('moves the connections of duplicates to the lowercase row, one per app', async () => {
    const { connections } = await migrate(
      [
        ['dup 1', 'u1', 'AB01'],
        ['dup 2', 'u1', 'Ab01'],
        ['kept', 'u1', 'ab01'],
        ['same key of another user', 'u2', 'ab01'],
        ['other key', 'u1', 'cd02'],
      ],
      [
        ['only on dup', 'dup 1', 'app a'],
        ['older', 'dup 1', 'app b'],
        ['newest', 'dup 2', 'app b'],
        ['in place', 'kept', 'app c'],
        ['blocked', 'dup 2', 'app c'],
        ['unrelated', 'other key', 'app a'],
      ],
    );
    expect(connections).toEqual({
      'only on dup': 'kept',
      older: 'dup 1',
      newest: 'kept',
      'in place': 'kept',
      blocked: 'dup 2',
      unrelated: 'other key',
    });
  });

  it('keeps the connection that works when an app has several', async () => {
    const { connections } = await migrate(
      [
        ['dup 1', 'u1', 'AB01'],
        ['dup 2', 'u1', 'Ab01'],
        ['kept', 'u1', 'ab01'],
      ],
      [
        ['a active', 'dup 1', 'app a', 'ACTIVE'],
        ['a revoked', 'kept', 'app a', 'REVOKED'],
        ['b active', 'dup 1', 'app b', 'ACTIVE'],
        ['b pending', 'kept', 'app b', 'PENDING'],
        ['c pending', 'dup 2', 'app c', 'PENDING'],
        ['c revoked', 'kept', 'app c', 'REVOKED'],
        ['d active', 'kept', 'app d', 'ACTIVE'],
        ['d revoked', 'dup 1', 'app d', 'REVOKED'],
        ['e active', 'dup 1', 'app e', 'ACTIVE'],
        ['e revoked', 'dup 2', 'app e', 'REVOKED'],
        ['f revoked', 'dup 1', 'app f', 'REVOKED'],
      ],
    );
    expect(connections).toEqual({
      'a active': 'kept',
      'a revoked': 'dup 1',
      'b active': 'kept',
      'b pending': 'dup 1',
      'c pending': 'kept',
      'c revoked': 'dup 2',
      'd active': 'kept',
      'd revoked': 'dup 1',
      'e active': 'kept',
      'e revoked': 'dup 2',
      'f revoked': 'kept',
    });
  });

  it('copes with connections that have an empty client key', async () => {
    const { connections } = await migrate(
      [
        ['dup', 'u1', 'AB01'],
        ['kept', 'u1', 'ab01'],
      ],
      [
        ['empty kept', 'kept', '', 'REVOKED'],
        ['empty dup', 'dup', '', 'ACTIVE'],
        ['revoked', 'kept', 'app a', 'REVOKED'],
        ['active', 'dup', 'app a', 'ACTIVE'],
        ['b revoked', 'kept', 'app b', 'REVOKED'],
        ['b active', 'dup', 'app b', 'ACTIVE'],
      ],
    );
    expect(connections).toEqual({
      'empty kept': 'dup',
      'empty dup': 'kept',
      revoked: 'dup',
      active: 'kept',
      'b revoked': 'dup',
      'b active': 'kept',
    });
  });
});
