import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';

const RUN = process.env['RUN_DB_TESTS'] === '1';
const MIGRATION =
  '../prisma/migrations/20270101220000_deduplicate_connection_permissions/migration.sql';

describe.skipIf(!RUN)('deduplicate_connection_permissions migration (DB integration)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });
  afterAll(async () => {
    if (prisma) await prisma.onModuleDestroy();
  });

  /** Runs the migration on `[id, connection, method, kind, allowed]` rows; returns the ids left. */
  async function migrate(rows: [string, string, string, number | null, boolean][]) {
    const sql = await readFile(new URL(MIGRATION, import.meta.url), 'utf8');
    return prisma.$transaction(async (tx) => {
      // A temporary table hides the real one, which other test files use at the same time. Without
      // the foreign key to bunker_connections, the rows need no connections.
      await tx.$executeRawUnsafe(
        `CREATE TEMP TABLE connection_permissions (LIKE public.connection_permissions INCLUDING ALL) ON COMMIT DROP`,
      );
      for (const [id, connection, method, kind, allowed] of rows)
        await tx.$executeRaw`INSERT INTO connection_permissions (id, connection_id, method, kind, allowed)
          VALUES (${id}, ${connection}, ${method}, ${kind}, ${allowed})`;
      await tx.$executeRawUnsafe(sql);
      const left = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM connection_permissions ORDER BY id`;
      return left.map((row) => row.id);
    });
  }

  it('the unique index lets rows without a kind repeat', async () => {
    // The reason for the migration: this insert does not fail.
    const left = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `CREATE TEMP TABLE connection_permissions (LIKE public.connection_permissions INCLUDING ALL) ON COMMIT DROP`,
      );
      await tx.$executeRaw`INSERT INTO connection_permissions (id, connection_id, method, kind, allowed)
        VALUES ('a', 'c1', 'nip44_encrypt', NULL, true), ('b', 'c1', 'nip44_encrypt', NULL, true)`;
      return tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM connection_permissions`;
    });
    expect(Number(left[0]?.n)).toBe(2);
  });

  it('keeps one row per connection, method and kind, a grant if there is one', async () => {
    const left = await migrate([
      ['a1 pending', 'c1', 'nip44_encrypt', null, false],
      ['a2 granted', 'c1', 'nip44_encrypt', null, true],
      ['a3 granted', 'c1', 'nip44_encrypt', null, true],
      ['b1 pending', 'c1', 'nip44_decrypt', null, false],
      ['b2 pending', 'c1', 'nip44_decrypt', null, false],
      ['c1 any kind', 'c1', 'sign_event', null, true],
      ['c2 any kind', 'c1', 'sign_event', null, true],
      ['d1 kind 1', 'c1', 'sign_event', 1, true],
      ['e1 other connection', 'c2', 'nip44_encrypt', null, true],
    ]);
    expect(left).toEqual([
      'a2 granted',
      'b1 pending',
      'c1 any kind',
      'd1 kind 1',
      'e1 other connection',
    ]);
  });
});
