import { z } from 'zod';

export const PaginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});
export type Pagination = z.infer<typeof PaginationSchema>;

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** Fixed periods of the dashboard. `7d` and `30d` are whole calendar days, today included. */
export const DASHBOARD_PRESETS = ['1h', '24h', '7d', '30d'] as const;
export type DashboardPreset = (typeof DASHBOARD_PRESETS)[number];
export type DashboardRange = DashboardPreset | 'custom';

/** Longest custom period, so that a request cannot ask for an unlimited number of chart points. */
export const MAX_CUSTOM_RANGE_DAYS = 3660;

/** First and last day (inclusive) of a custom period, as calendar dates in the user's time zone. */
export const CustomRangeSchema = z
  .object({
    from: z.iso.date('from must be a date (YYYY-MM-DD)'),
    to: z.iso.date('to must be a date (YYYY-MM-DD)'),
  })
  .refine((r) => r.from >= '2000-01-01', 'from must not be before 2000-01-01')
  .refine((r) => r.from <= r.to, 'from must not be after to')
  .refine(
    (r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 < MAX_CUSTOM_RANGE_DAYS,
    `The period must not be longer than ${MAX_CUSTOM_RANGE_DAYS} days`,
  );
export type CustomRange = z.infer<typeof CustomRangeSchema>;

/** Time covered by one point of the activity chart. */
export type ActivityBucketUnit = '5min' | 'hour' | 'day' | 'week' | 'month';

export interface DashboardStatsDto {
  activeSessions: number;
  totalConnections: number;
  activeConnections: number;
  signingActions24h: number;
  signingActions7d: number;
  signingByMethod: Record<string, number>;
  signingByKind: Record<string, number>;
  activityBuckets: Array<{ label: string; count: number }>;
  bucketUnit: ActivityBucketUnit;
  chartRange: DashboardRange;
  /** Time of the user's first logged action, or null when there is none. */
  oldestActionAt: string | null;
  /** Distinct connection names the user has, for filter dropdowns. */
  connectionNames: string[];
  /** Distinct methods seen, for filter dropdowns. */
  methods: string[];
}

export interface ActivityLogEntry {
  id: string;
  method: string;
  eventKind?: number | null;
  connectionName: string;
  result: string;
  timestamp: string;
}

/** Errors that the web interface shows in the user's language. */
export const API_ERROR_CODES = [
  'CONNECTION_NOT_FOUND',
  'CREDENTIALS_FORMAT',
  'CURRENT_PASSWORD_INCORRECT',
  'INVALID_CREDENTIALS',
  'KEY_HAS_CONNECTIONS',
  'KEY_INVALID',
  'KEY_LABEL_LENGTH',
  'KEY_NOT_FOUND',
  'PASSKEY_LOGIN_FAILED',
  'PASSKEY_NOT_FOUND',
  'PERMISSIONS_INVALID',
  'RECOVERY_CODE_INVALID',
  'REGISTRATION_DISABLED',
  'RELAY_URL_INVALID',
  'RELAY_URL_NOT_WSS',
  'RELAY_URL_PRIVATE',
  'SETTINGS_INVALID',
  'TOTP_CODE_INVALID',
  'TOTP_TOO_MANY_ATTEMPTS',
  'URI_INVALID',
  'USERNAME_TAKEN',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const ApiErrorSchema = z.object({
  statusCode: z.number(),
  message: z.string(),
  error: z.string().optional(),
  code: z.enum(API_ERROR_CODES).optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** What is running. `null` means unknown. */
export interface BuildInfoDto {
  version: string | null;
  /** Full commit hash. */
  commit: string | null;
}
