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

  it('rewrites uppercase keys, except where a user has the same key twice', async () => {
    const sql = await readFile(new URL(MIGRATION, import.meta.url), 'utf8');
    const rows = await prisma.$transaction(async (tx) => {
      // A temporary table hides the real one, which other test files use at the same time.
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE nsec_keys (LIKE public.nsec_keys INCLUDING ALL) ON COMMIT DROP',
      );
      await tx.$executeRawUnsafe(`INSERT INTO nsec_keys (id, user_id, public_key, encrypted_nsec)
        VALUES ('upper', 'u1', 'AB01', ''), ('lower', 'u1', 'cd02', ''),
               ('other user', 'u2', 'Ab01', ''),
               ('twice 1', 'u3', 'EF03', ''), ('twice 2', 'u3', 'ef03', '')`);
      await tx.$executeRawUnsafe(sql);
      return tx.$queryRawUnsafe<{ id: string; public_key: string }[]>(
        'SELECT id, public_key FROM nsec_keys',
      );
    });
    expect(Object.fromEntries(rows.map((row) => [row.id, row.public_key]))).toEqual({
      upper: 'ab01',
      lower: 'cd02',
      'other user': 'ab01',
      'twice 1': 'EF03',
      'twice 2': 'ef03',
    });
  });
});
