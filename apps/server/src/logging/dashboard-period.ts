import {
  DEFAULT_LANGUAGE,
  type ActivityBucketUnit,
  type CustomRange,
  type DashboardPreset,
} from '@bunker46/shared-types';

/**
 * Turns the period chosen on the dashboard into instants and chart points.
 *
 * Calendar days are days in the user's time zone. All boundaries are computed here and not in SQL, so
 * days with a clock change (23 or 25 hours) are right and Postgres never sees a time zone name.
 */

export type PeriodRequest = { range: DashboardPreset } | ({ range: 'custom' } & CustomRange);

/** `end` is exclusive. Without it, the period runs until now. */
export interface TimeSpan {
  start: Date;
  end?: Date;
}

export interface Period extends TimeSpan {
  unit: ActivityBucketUnit;
  /** Chart points in ascending order. Each one ends where the next one starts. */
  buckets: Array<{ start: Date; label: string }>;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Longest custom periods, in days, that are shown per hour, day and week. */
const MAX_DAYS_PER_HOUR = 2;
const MAX_DAYS_PER_DAY = 62;
const MAX_DAYS_PER_WEEK = 366;

export function resolveTimeZone(tz: string | undefined): string {
  if (!tz || !tz.trim()) return 'UTC';
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz.trim() });
    return tz.trim();
  } catch {
    return 'UTC';
  }
}

export function createdAtFilter({ start, end }: TimeSpan): { gte: Date; lt?: Date } {
  return end ? { gte: start, lt: end } : { gte: start };
}

/** Clock time in `timeZone` at `ms`, expressed as if it were UTC. */
function createClock(timeZone: string): (ms: number) => number {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  return (ms) => {
    const parts = new Map(format.formatToParts(ms).map((p) => [p.type, Number(p.value)]));
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
    return Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
  };
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function countDays(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
}

/** First day of the week (Monday) or month after the one that contains `date`. */
function nextBucketDate(date: string, unit: 'day' | 'week' | 'month'): string {
  if (unit === 'day') return addDays(date, 1);
  const d = new Date(date);
  if (unit === 'week') return addDays(date, 7 - ((d.getUTCDay() + 6) % 7));
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export function resolvePeriod(
  request: PeriodRequest,
  now: Date,
  tz?: string,
  locale: string = DEFAULT_LANGUAGE,
): Period {
  const timeZone = resolveTimeZone(tz);
  const clock = createClock(timeZone);
  const nowMs = now.getTime();

  const labeller = (options: Intl.DateTimeFormatOptions) => {
    const format = new Intl.DateTimeFormat(locale, { timeZone, ...options });
    return (ms: number) => ({ start: new Date(ms), label: format.format(ms) });
  };
  const timeOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  const dayOptions = { month: 'short', day: 'numeric' } as const;

  /** Times that occur twice, because the clock goes back, also get the time zone offset. */
  const withTimeLabels = (starts: number[], options: Intl.DateTimeFormatOptions) => {
    const buckets = starts.map(labeller(options));
    const repeated = new Set(
      buckets.map((b) => b.label).filter((label, i, all) => all.indexOf(label) !== i),
    );
    const withOffset = labeller({ ...options, timeZoneName: 'short' });
    return buckets.map((b) => (repeated.has(b.label) ? withOffset(b.start.getTime()) : b));
  };

  /** First instant of a calendar date. */
  const startOfDay = (date: string): number => {
    const midnight = Date.parse(date);
    const offsetAt = (ms: number) => clock(ms) - Math.floor(ms / 1000) * 1000;
    const first = midnight - offsetAt(midnight);
    const second = midnight - offsetAt(first);
    // They only keep disagreeing when the clock skips midnight. The day then starts at the change.
    return midnight - offsetAt(second) === second ? second : Math.max(first, second);
  };

  /** The `count` slots of `step` up to and including the current one. */
  const slotsUntilNow = (count: number, step: number) => {
    const current = Math.floor(nowMs / step) * step;
    const starts = Array.from({ length: count }, (_, i) => current - (count - 1 - i) * step);
    return withTimeLabels(starts, timeOptions);
  };

  /** Points from `from` to `to`, without those that are still in the future. */
  const calendarBuckets = (
    from: string,
    to: string,
    unit: 'day' | 'week' | 'month',
    options: Intl.DateTimeFormatOptions,
  ) => {
    const starts: number[] = [];
    for (let date = from; date <= to; date = nextBucketDate(date, unit)) {
      const start = startOfDay(date);
      if (start > nowMs) break;
      starts.push(start);
    }
    return starts.map(labeller(options));
  };

  switch (request.range) {
    case '1h':
      return {
        start: new Date(nowMs - HOUR_MS),
        unit: '5min',
        buckets: slotsUntilNow(12, 5 * MINUTE_MS),
      };
    case '24h':
      return {
        start: new Date(nowMs - DAY_MS),
        unit: 'hour',
        buckets: slotsUntilNow(24, HOUR_MS),
      };
    case '7d':
    case '30d': {
      const today = new Date(clock(nowMs)).toISOString().slice(0, 10);
      const from = addDays(today, request.range === '7d' ? -6 : -29);
      return {
        start: new Date(startOfDay(from)),
        unit: 'day',
        buckets: calendarBuckets(
          from,
          today,
          'day',
          request.range === '7d' ? { weekday: 'short' } : dayOptions,
        ),
      };
    }
    case 'custom': {
      const { from, to } = request;
      const start = startOfDay(from);
      const end = startOfDay(addDays(to, 1));
      const span = { start: new Date(start), end: new Date(end) };
      const days = countDays(from, to);

      if (days <= MAX_DAYS_PER_HOUR) {
        const starts: number[] = [];
        for (let ms = start; ms < end && ms <= nowMs; ms += HOUR_MS) starts.push(ms);
        const options = days === 1 ? timeOptions : { ...dayOptions, ...timeOptions };
        return { ...span, unit: 'hour', buckets: withTimeLabels(starts, options) };
      }
      const unit = days <= MAX_DAYS_PER_DAY ? 'day' : days <= MAX_DAYS_PER_WEEK ? 'week' : 'month';
      const options =
        unit === 'month' ? ({ month: 'short', year: 'numeric' } as const) : dayOptions;
      return { ...span, unit, buckets: calendarBuckets(from, to, unit, options) };
    }
  }
}
