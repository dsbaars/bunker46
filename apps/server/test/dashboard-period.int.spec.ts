import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { LoggingService } from '../src/logging/logging.service.js';
import { StatsService } from '../src/logging/stats.service.js';
import { resolvePeriod } from '../src/logging/dashboard-period.js';

/**
 * DB integration test for custom periods: the chart is counted with raw SQL, which mocks cannot
 * check. Opt-in with RUN_DB_TESTS=1, see audit-retention.int.spec.ts.
 */
const RUN = process.env['RUN_DB_TESTS'] === '1';

describe.skipIf(!RUN)('dashboard periods (DB integration)', () => {
  const request = { range: 'custom', from: '2026-03-28', to: '2026-03-30' } as const;
  const tz = 'Europe/Amsterdam';
  let prisma: PrismaService;
  let userId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    if (prisma) await prisma.onModuleDestroy();
  });

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: { username: `period-${Date.now()}-${Math.random()}`, passwordHash: 'x' },
    });
    userId = user.id;
    // 29 March has 23 hours in Amsterdam, so its bounds are 23:00Z and 22:00Z.
    const times = [
      '2026-03-27T22:59:59.999Z', // before the period
      '2026-03-27T23:00:00.000Z', // 28 March, first moment
      '2026-03-28T22:59:59.999Z', // 28 March, last moment
      '2026-03-28T23:00:00.000Z', // 29 March, first moment
      '2026-03-29T21:59:59.999Z', // 29 March, last moment
      '2026-03-29T22:00:00.000Z', // 30 March, first moment
      '2026-03-30T21:59:59.999Z', // 30 March, last moment
      '2026-03-30T22:00:00.000Z', // after the period
    ];
    await prisma.signingLog.createMany({
      data: times.map((createdAt) => ({
        userId,
        connectionName: 'App',
        clientPubkey: 'pk',
        method: 'ping',
        result: 'APPROVED' as const,
        durationMs: 1,
        createdAt: new Date(createdAt),
      })),
    });
  });

  it('counts every action on its own day in the time zone of the user', async () => {
    const stats = await new StatsService(prisma).getDashboardStats(userId, request, tz);
    expect(stats.activityBuckets).toEqual([
      { label: 'Mar 28', count: 2 },
      { label: 'Mar 29', count: 2 },
      { label: 'Mar 30', count: 2 },
    ]);
    expect(stats.signingByMethod).toEqual({ ping: 6 });
    expect(stats.oldestActionAt).toBe('2026-03-27T22:59:59.999Z');
  });

  it('shows the same actions in the activity feed', async () => {
    const period = resolvePeriod(request, new Date(), tz);
    const feed = await new LoggingService(prisma).getDashboardActivity(
      userId,
      1,
      15,
      undefined,
      undefined,
      period,
    );
    expect(feed.total).toBe(6);
  });

  it('counts recent actions in every preset', async () => {
    await prisma.signingLog.create({
      data: {
        userId,
        connectionName: 'App',
        clientPubkey: 'pk',
        method: 'ping',
        result: 'APPROVED',
        durationMs: 1,
      },
    });
    for (const range of ['1h', '24h', '7d', '30d'] as const) {
      const stats = await new StatsService(prisma).getDashboardStats(userId, { range }, tz);
      expect(stats.activityBuckets.at(-1)!.count, range).toBeGreaterThanOrEqual(1);
    }
  });
});
