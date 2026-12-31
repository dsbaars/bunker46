import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '@/generated/prisma/client.js';
import type { DashboardStatsDto } from '@bunker46/shared-types';
import {
  createdAtFilter,
  resolvePeriod,
  type Period,
  type PeriodRequest,
} from './dashboard-period.js';

@Injectable()
export class StatsService {
  constructor(private readonly prisma: PrismaService) {}

  async getDashboardStats(
    userId: string,
    request: PeriodRequest = { range: '7d' },
    tz?: string,
    locale?: string,
  ): Promise<DashboardStatsDto> {
    const now = new Date();
    const period = resolvePeriod(request, now, tz, locale);
    const createdAt = createdAtFilter(period);
    const twentyFourHoursAgo = resolvePeriod({ range: '24h' }, now, tz).start;
    // The same days as the 7d charts, so that the totals agree.
    const sevenDaysAgo = resolvePeriod({ range: '7d' }, now, tz).start;

    const [
      activeSessions,
      totalConnections,
      activeConnections,
      signingActions24h,
      signingActions7d,
      methodCounts,
      kindCounts,
      connectionNames,
      distinctMethods,
      oldestLog,
      activityBuckets,
    ] = await Promise.all([
      this.prisma.session.count({ where: { userId, expiresAt: { gt: now } } }),
      this.prisma.bunkerConnection.count({ where: { userId } }),
      this.prisma.bunkerConnection.count({ where: { userId, status: 'ACTIVE' } }),
      this.prisma.signingLog.count({
        where: { userId, createdAt: { gte: twentyFourHoursAgo } },
      }),
      this.prisma.signingLog.count({
        where: { userId, createdAt: { gte: sevenDaysAgo } },
      }),
      this.prisma.signingLog.groupBy({
        by: ['method'],
        where: { userId, createdAt },
        _count: { method: true },
      }),
      this.prisma.signingLog.groupBy({
        by: ['eventKind'],
        where: {
          userId,
          createdAt,
          eventKind: { not: null },
        },
        _count: { eventKind: true },
      }),
      // Union of live connection names + names preserved on logs, so deleted connections
      // (whose logs survive with connectionId=null) remain filterable in the dashboard.
      Promise.all([
        this.prisma.bunkerConnection.findMany({ where: { userId }, select: { name: true } }),
        this.prisma.signingLog.groupBy({ by: ['connectionName'], where: { userId } }),
      ]).then(([conns, logs]) => {
        const names = new Set<string>();
        for (const c of conns) names.add(c.name);
        for (const l of logs) names.add(l.connectionName);
        return Array.from(names).sort();
      }),
      this.prisma.signingLog
        .groupBy({ by: ['method'], where: { userId } })
        .then((rows) => rows.map((r) => r.method).sort()),
      this.prisma.signingLog.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.countActivity(userId, period),
    ]);

    const signingByMethod: Record<string, number> = {};
    for (const mc of methodCounts) {
      signingByMethod[mc.method] = mc._count.method;
    }

    const signingByKind: Record<string, number> = {};
    for (const kc of kindCounts) {
      if (kc.eventKind != null) {
        signingByKind[String(kc.eventKind)] = kc._count.eventKind!;
      }
    }

    return {
      activeSessions,
      totalConnections,
      activeConnections,
      signingActions24h,
      signingActions7d,
      signingByMethod,
      signingByKind,
      activityBuckets,
      bucketUnit: period.unit,
      chartRange: request.range,
      oldestActionAt: oldestLog?.createdAt.toISOString() ?? null,
      connectionNames,
      methods: distinctMethods,
    };
  }

  private async countActivity(
    userId: string,
    { start, end, buckets }: Period,
  ): Promise<Array<{ label: string; count: number }>> {
    // The whole period can be in the future.
    if (buckets.length === 0) return [];

    // WIDTH_BUCKET gives the 1-based position of the last boundary at or before created_at.
    const boundaries = buckets.map((b) => b.start.getTime() / 1000);
    const rows = await this.prisma.$queryRaw<Array<{ position: number; count: bigint }>>`
      SELECT
        WIDTH_BUCKET(EXTRACT(EPOCH FROM created_at)::float8, ${boundaries}::float8[]) AS position,
        COUNT(*) AS count
      FROM signing_logs
      WHERE user_id = ${userId}
        AND created_at >= ${start}
        ${end ? Prisma.sql`AND created_at < ${end}` : Prisma.empty}
      GROUP BY position
    `;
    const counts = new Map(rows.map((r) => [r.position, Number(r.count)]));
    return buckets.map(({ label }, i) => ({ label, count: counts.get(i + 1) ?? 0 }));
  }
}
