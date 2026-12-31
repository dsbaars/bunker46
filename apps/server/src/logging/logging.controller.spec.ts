import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { LoggingController } from './logging.controller.js';
import type { LoggingService } from './logging.service.js';
import type { StatsService } from './stats.service.js';

describe('LoggingController periods', () => {
  const req = { user: { sub: 'user-1' } } as never;
  const getDashboardStats = vi.fn();
  const getDashboardActivity = vi.fn();
  let controller: LoggingController;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new LoggingController(
      { getDashboardActivity } as unknown as LoggingService,
      { getDashboardStats } as unknown as StatsService,
    );
  });

  it('passes a custom period on', async () => {
    await controller.getDashboardStats(req, 'custom', 'UTC', '2026-12-01', '2026-12-10');
    expect(getDashboardStats).toHaveBeenCalledWith(
      'user-1',
      { range: 'custom', from: '2026-12-01', to: '2026-12-10' },
      'UTC',
      'en',
    );
  });

  it.each([
    ['de-AT', 'de-AT'],
    ['ja-JP', 'en'],
    ['not a locale', 'en'],
  ])('labels the chart for %s in %s', async (locale, expected) => {
    await controller.getDashboardStats(req, '7d', 'UTC', undefined, undefined, locale);
    expect(getDashboardStats).toHaveBeenCalledWith('user-1', { range: '7d' }, 'UTC', expected);
  });

  it('falls back to 7d for an unknown range', async () => {
    await controller.getDashboardStats(req, '1y');
    expect(getDashboardStats).toHaveBeenCalledWith('user-1', { range: '7d' }, undefined, 'en');
  });

  it.each([
    ['missing dates', undefined, undefined],
    ['a date that does not exist', '2026-02-30', '2026-03-01'],
    ['from after to', '2026-12-10', '2026-12-01'],
    ['a period that is too long', '2001-01-01', '2026-12-01'],
  ])('refuses %s', async (_name, from, to) => {
    await expect(
      controller.getDashboardStats(req, 'custom', 'UTC', from, to),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.getDashboardActivity(req, '1', '15', '', '', 'custom', 'UTC', from, to),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('limits the activity feed to the period, only when one is given', async () => {
    await controller.getDashboardActivity(req, '2', '15', 'App');
    expect(getDashboardActivity).toHaveBeenLastCalledWith(
      'user-1',
      2,
      15,
      'App',
      undefined,
      undefined,
    );

    await controller.getDashboardActivity(
      req,
      '1',
      '15',
      '',
      '',
      'custom',
      'UTC',
      '2026-12-01',
      '2026-12-10',
    );
    expect(getDashboardActivity.mock.lastCall![5]).toMatchObject({
      start: new Date('2026-12-01T00:00:00Z'),
      end: new Date('2026-12-11T00:00:00Z'),
    });
  });
});
