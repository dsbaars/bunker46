import { BadRequestException, Controller, Get, Param, Query, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { TotpVerifiedGuard } from '../auth/guards/totp-verified.guard.js';
import { LoggingService } from './logging.service.js';
import { StatsService } from './stats.service.js';
import { resolvePeriod, type PeriodRequest } from './dashboard-period.js';
import { CustomRangeSchema, DASHBOARD_PRESETS, supportedLocale } from '@bunker46/shared-types';
import type { FastifyRequest } from 'fastify';

type AuthReq = FastifyRequest & { user: { sub: string } };

/** Unknown values fall back to 7d, but a custom period without valid dates is an error. */
function parsePeriodRequest(range?: string, from?: string, to?: string): PeriodRequest {
  if (range === 'custom') {
    const parsed = CustomRangeSchema.safeParse({ from, to });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Invalid period');
    }
    return { range, ...parsed.data };
  }
  return { range: DASHBOARD_PRESETS.find((r) => r === range) ?? '7d' };
}

@ApiTags('logging')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, TotpVerifiedGuard)
@Controller('api')
export class LoggingController {
  constructor(
    private readonly loggingService: LoggingService,
    private readonly statsService: StatsService,
  ) {}

  @Get('connections/:id/logs')
  async getConnectionLogs(
    @Req() req: AuthReq,
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.loggingService.getLogsForConnection(
      id,
      req.user.sub,
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 20,
    );
  }

  @Get('dashboard/stats')
  async getDashboardStats(
    @Req() req: AuthReq,
    @Query('range') range?: string,
    @Query('tz') tz?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    /** Language and region of the chart labels, such as `de-AT`. */
    @Query('locale') locale?: string,
  ) {
    return this.statsService.getDashboardStats(
      req.user.sub,
      parsePeriodRequest(range, from, to),
      tz,
      supportedLocale(locale),
    );
  }

  @Get('dashboard/activity')
  async getDashboardActivity(
    @Req() req: AuthReq,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('connection') connection?: string,
    @Query('method') method?: string,
    @Query('range') range?: string,
    @Query('tz') tz?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.loggingService.getDashboardActivity(
      req.user.sub,
      page ? parseInt(page, 10) : 1,
      limit ? Math.min(parseInt(limit, 10) || 15, 100) : 15,
      connection || undefined,
      method || undefined,
      // Without a range, the feed is not limited to a period.
      range ? resolvePeriod(parsePeriodRequest(range, from, to), new Date(), tz) : undefined,
    );
  }
}
