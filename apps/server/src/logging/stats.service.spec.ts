import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StatsService } from './stats.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

describe('StatsService', () => {
  let service: StatsService;
  let prisma: Partial<PrismaService>;

  beforeEach(() => {
    prisma = {
      session: { count: vi.fn().mockResolvedValue(2) },
      bunkerConnection: {
        count: vi.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(3),
        findMany: vi.fn().mockResolvedValue([{ name: 'App' }, { name: 'Other' }]),
      },
      signingLog: {
        count: vi.fn().mockResolvedValueOnce(10).mockResolvedValueOnce(42),
        // Call order in getDashboardStats: methodCounts, kindCounts, connectionNames, distinctMethods.
        groupBy: vi
          .fn()
          .mockResolvedValueOnce([
            { method: 'sign_event', _count: { method: 8 } },
            { method: 'ping', _count: { method: 2 } },
          ])
          .mockResolvedValueOnce([{ eventKind: 1, _count: { eventKind: 5 } }])
          .mockResolvedValueOnce([{ connectionName: 'App' }, { connectionName: 'Deleted App' }])
          .mockResolvedValueOnce([{ method: 'sign_event' }, { method: 'ping' }]),
        findMany: vi.fn(),
        findFirst: vi.fn().mockResolvedValue({ createdAt: new Date('2026-02-17T10:00:00Z') }),
      },
      $queryRaw: vi.fn().mockResolvedValue([
        { position: 5, count: BigInt(5) },
        { position: 7, count: BigInt(25) },
      ]),
    };
    service = new StatsService(prisma as PrismaService);
  });

  describe('getDashboardStats', () => {
    it('should return dashboard stats with correct shape', async () => {
      const result = await service.getDashboardStats('user-1');
      expect(result).toMatchObject({
        activeSessions: 2,
        totalConnections: 5,
        activeConnections: 3,
        signingActions24h: 10,
        signingActions7d: 42,
        signingByMethod: { sign_event: 8, ping: 2 },
        signingByKind: { '1': 5 },
        bucketUnit: 'day',
        chartRange: '7d',
        oldestActionAt: '2026-02-17T10:00:00.000Z',
        // Union of live connection names (App, Other) + names preserved on logs (App, Deleted App),
        // so a deleted connection stays filterable.
        connectionNames: ['App', 'Deleted App', 'Other'],
        methods: ['ping', 'sign_event'],
      });
      // Points without a row are 0.
      expect(result.activityBuckets.map((b) => b.count)).toEqual([0, 0, 0, 0, 5, 0, 25]);
    });

    it('limits the charts to a custom period', async () => {
      const result = await service.getDashboardStats(
        'user-1',
        { range: 'custom', from: '2026-02-01', to: '2026-02-10' },
        'UTC',
      );
      expect(result.chartRange).toBe('custom');
      expect(result.activityBuckets).toHaveLength(10);
      for (const [args] of vi.mocked(prisma.signingLog!.groupBy!).mock.calls.slice(0, 2)) {
        expect(args.where).toMatchObject({
          createdAt: {
            gte: new Date('2026-02-01T00:00:00Z'),
            lt: new Date('2026-02-11T00:00:00Z'),
          },
        });
      }
    });

    it('has no oldest action without logs', async () => {
      vi.mocked(prisma.signingLog!.findFirst!).mockResolvedValue(null);
      expect((await service.getDashboardStats('user-1')).oldestActionAt).toBeNull();
    });

    it('should call prisma with userId and time bounds', async () => {
      await service.getDashboardStats('user-99');
      expect(prisma.session?.count).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ userId: 'user-99' }) }),
      );
      expect(prisma.bunkerConnection?.count).toHaveBeenCalledTimes(2);
      // connectionNames now unions live connection names with names preserved on logs, sorted in JS.
      expect(prisma.bunkerConnection?.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-99' },
        select: { name: true },
      });
      expect(prisma.signingLog?.count).toHaveBeenCalledTimes(2);
      expect(prisma.signingLog?.groupBy).toHaveBeenCalledTimes(4);
      expect(prisma.$queryRaw).toHaveBeenCalled();
    });

    it('scopes every signingLog query by the denormalized userId, not the connection relation', async () => {
      await service.getDashboardStats('user-99');
      // A revert to `connection: { userId }` would silently drop deleted-connection logs from
      // counts/charts — assert the denormalized scoping on every count + groupBy call.
      const calls = [
        ...vi.mocked(prisma.signingLog!.count!).mock.calls,
        ...vi.mocked(prisma.signingLog!.groupBy!).mock.calls,
      ];
      expect(calls.length).toBeGreaterThan(0);
      for (const [args] of calls) {
        expect(args.where).toMatchObject({ userId: 'user-99' });
        expect(args.where).not.toHaveProperty('connection');
      }
    });
  });
});
