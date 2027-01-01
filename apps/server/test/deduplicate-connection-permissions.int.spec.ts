import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Prisma } from '@/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const RUN = process.env['RUN_DB_TESTS'] === '1';
const MIGRATION =
  '../prisma/migrations/20270101220000_deduplicate_connection_permissions/migration.sql';
const INDEX = 'connection_permissions_connection_id_method_kind_key';

describe.skipIf(!RUN)('deduplicate_connection_permissions migration (DB integration)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });
  afterAll(async () => {
    if (prisma) await prisma.onModuleDestroy();
  });

  /**
   * A temporary table hides the real one, which other test files use. It gets the index from before
   * the migration, under the same name, so that the migration's DROP INDEX finds this one first.
   * Without the foreign key to bunker_connections, the rows need no connections.
   */
  async function oldTable(tx: Prisma.TransactionClient) {
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE connection_permissions (LIKE public.connection_permissions INCLUDING DEFAULTS) ON COMMIT DROP`,
    );
    await tx.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "${INDEX}" ON connection_permissions (connection_id, method, kind)`,
    );
    const temp = await tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_indexes WHERE indexname = ${INDEX} AND schemaname LIKE 'pg_temp%'`;
    expect(Number(temp[0]?.n)).toBe(1);
  }

  async function insert(
    tx: Prisma.TransactionClient,
    rows: [string, string, string, number | null, boolean][],
  ) {
    for (const [id, connection, method, kind, allowed] of rows)
      await tx.$executeRaw`INSERT INTO connection_permissions (id, connection_id, method, kind, allowed)
        VALUES (${id}, ${connection}, ${method}, ${kind}, ${allowed})`;
  }

  async function runMigration(tx: Prisma.TransactionClient) {
    const sql = await readFile(new URL(MIGRATION, import.meta.url), 'utf8');
    await tx.$executeRawUnsafe(sql);
  }

  it('the old index lets rows without a kind repeat', async () => {
    const count = await prisma.$transaction(async (tx) => {
      await oldTable(tx);
      await insert(tx, [
        ['a', 'c1', 'nip44_encrypt', null, true],
        ['b', 'c1', 'nip44_encrypt', null, true],
      ]);
      return tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM connection_permissions`;
    });
    expect(Number(count[0]?.n)).toBe(2);
  });

  it('keeps one row per connection, method and kind, a grant if there is one', async () => {
    const left = await prisma.$transaction(async (tx) => {
      await oldTable(tx);
      await insert(tx, [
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
      await runMigration(tx);
      return tx.$queryRaw<{ id: string }[]>`SELECT id FROM connection_permissions ORDER BY id`;
    });
    expect(left.map((row) => row.id)).toEqual([
      'a2 granted',
      'b1 pending',
      'c1 any kind',
      'd1 kind 1',
      'e1 other connection',
    ]);
  });

  it('afterwards the index refuses a second row without a kind', async () => {
    const result = await prisma.$transaction(async (tx) => {
      await oldTable(tx);
      await insert(tx, [['a', 'c1', 'nip44_encrypt', null, true]]);
      await runMigration(tx);
      // What createMany with skipDuplicates does: the duplicate is skipped, not stored.
      const skipped =
        await tx.$executeRaw`INSERT INTO connection_permissions (id, connection_id, method, kind, allowed)
        VALUES ('b', 'c1', 'nip44_encrypt', NULL, false) ON CONFLICT DO NOTHING`;
      const rows = await tx.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM connection_permissions`;
      return { skipped, rows: Number(rows[0]?.n) };
    });
    expect(result).toEqual({ skipped: 0, rows: 1 });
  });

  it('the migrated database has the index with NULLS NOT DISTINCT', async () => {
    const rows = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${INDEX}`;
    expect(rows[0]?.indexdef).toContain('NULLS NOT DISTINCT');
  });
});
