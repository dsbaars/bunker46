import { describe, it, expect } from 'vitest';
import { resolvePeriod } from './dashboard-period.js';

const now = new Date('2026-12-31T22:30:00Z'); // 23:30 in Amsterdam
const AMS = 'Europe/Amsterdam';

const custom = (from: string, to: string, tz = AMS, at = now) =>
  resolvePeriod({ range: 'custom', from, to }, at, tz);
const starts = (p: { buckets: Array<{ start: Date }> }) =>
  p.buckets.map((b) => b.start.toISOString());
const labels = (p: { buckets: Array<{ label: string }> }) => p.buckets.map((b) => b.label);

describe('resolvePeriod', () => {
  it('uses 12 slots of 5 minutes for 1h and 24 hours for 24h', () => {
    const hour = resolvePeriod({ range: '1h' }, now, AMS);
    expect(hour.unit).toBe('5min');
    expect(hour.buckets).toHaveLength(12);
    expect(hour.buckets.at(-1)!.label).toBe('23:30');

    const day = resolvePeriod({ range: '24h' }, now, AMS);
    expect(day.unit).toBe('hour');
    expect(day.buckets).toHaveLength(24);
    expect(labels(day)).toContain('00:00');
  });

  it('counts 7d and 30d in calendar days of the time zone, today included', () => {
    const week = resolvePeriod({ range: '7d' }, now, AMS);
    expect(week.start.toISOString()).toBe('2026-12-24T23:00:00.000Z');
    expect(week.end).toBeUndefined();
    expect(labels(week)).toEqual(['Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu']);

    // Half an hour before midnight in Amsterdam it is already 1 January in Tokyo.
    const tokyo = resolvePeriod({ range: '30d' }, now, 'Asia/Tokyo');
    expect(tokyo.buckets).toHaveLength(30);
    expect(tokyo.buckets.at(-1)!.label).toBe('Jan 1');
  });

  it('includes the whole last day of a custom period', () => {
    const p = custom('2026-12-01', '2026-12-10');
    expect(p.start.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(p.end!.toISOString()).toBe('2026-12-10T23:00:00.000Z');
    expect(p.unit).toBe('day');
    expect(p.buckets).toHaveLength(10);
  });

  it('picks the unit from the length of the period', () => {
    expect(custom('2026-12-01', '2026-12-01').unit).toBe('hour');
    expect(custom('2026-12-01', '2026-12-02').unit).toBe('hour');
    expect(custom('2026-12-01', '2026-12-03').unit).toBe('day');
    expect(custom('2026-10-01', '2026-12-01').unit).toBe('day');
    expect(custom('2026-10-01', '2026-12-02').unit).toBe('week');
    expect(custom('2025-12-31', '2026-12-31').unit).toBe('week');
    expect(custom('2025-12-30', '2026-12-31').unit).toBe('month');
  });

  it('starts at the chosen date and then on Mondays or on the 1st', () => {
    // 1 October 2026 is a Thursday.
    expect(labels(custom('2026-10-01', '2026-12-20')).slice(0, 3)).toEqual([
      'Oct 1',
      'Oct 5',
      'Oct 12',
    ]);
    expect(labels(custom('2025-11-15', '2026-12-20')).slice(0, 3)).toEqual([
      'Nov 2025',
      'Dec 2025',
      'Jan 2026',
    ]);
  });

  it('writes the labels in the given language', () => {
    const inLocale = (request: Parameters<typeof resolvePeriod>[0], locale: string) =>
      labels(resolvePeriod(request, now, AMS, locale));
    expect(inLocale({ range: '7d' }, 'nl-NL')).toEqual(['vr', 'za', 'zo', 'ma', 'di', 'wo', 'do']);
    expect(inLocale({ range: '1h' }, 'fr-FR').at(-1)).toBe('23:30');
    const months = { range: 'custom', from: '2025-11-15', to: '2026-12-20' } as const;
    expect(inLocale(months, 'es-ES')[2]).toBe('ene 2026');
  });

  it('gives a day with a clock change 23 or 25 hours', () => {
    expect(custom('2026-03-29', '2026-03-29').buckets).toHaveLength(23);
    expect(custom('2026-10-25', '2026-10-25').buckets).toHaveLength(25);
    expect(starts(custom('2026-10-24', '2026-10-26'))).toEqual([
      '2026-10-23T22:00:00.000Z',
      '2026-10-24T22:00:00.000Z',
      '2026-10-25T23:00:00.000Z',
    ]);
  });

  it('adds the offset to an hour that occurs twice', () => {
    const repeated = ['02:00 GMT+2', '02:00 GMT+1'];
    const day = labels(custom('2026-10-25', '2026-10-25'));
    expect(day.slice(1, 5)).toEqual(['01:00', ...repeated, '03:00']);
    expect(new Set(day).size).toBe(25);

    const last24h = labels(resolvePeriod({ range: '24h' }, new Date('2026-10-25T11:00:00Z'), AMS));
    expect(last24h).toEqual(expect.arrayContaining(repeated));
    expect(new Set(last24h).size).toBe(24);

    expect(new Set(labels(custom('2026-10-24', '2026-10-25'))).size).toBe(49);
  });

  it('starts the day at the clock change when midnight is skipped', () => {
    // West and east of UTC: the clock goes from 00:00 to 01:00.
    expect(custom('2026-09-06', '2026-09-06', 'America/Santiago').start.toISOString()).toBe(
      '2026-09-06T04:00:00.000Z',
    );
    expect(custom('2026-03-29', '2026-03-29', 'Asia/Beirut').start.toISOString()).toBe(
      '2026-03-28T22:00:00.000Z',
    );
  });

  it('leaves out points in the future', () => {
    const noon = new Date('2026-12-31T11:30:00Z');
    expect(custom('2026-12-31', '2026-12-31', AMS, noon).buckets.at(-1)!.label).toBe('12:00');
    expect(custom('2027-02-01', '2027-02-10').buckets).toEqual([]);
  });

  it('falls back to UTC for an unknown time zone', () => {
    expect(custom('2026-12-01', '2026-12-05', 'Not/AZone').start.toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
  });
});
