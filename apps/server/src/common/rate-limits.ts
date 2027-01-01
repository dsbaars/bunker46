import type { ThrottlerModuleOptions } from '@nestjs/throttler';

const MINUTE_MS = 60_000;

/**
 * Applies to every route, counted per route and client IP. Do not add a stricter limit to this list:
 * it would apply to every route too. Use `@Throttle` on the route instead, with a limit from below.
 */
export const RATE_LIMITS: ThrottlerModuleOptions = [{ ttl: MINUTE_MS, limit: 100 }];

/** For routes where someone could guess a password, code or passkey, or create accounts. */
export const CREDENTIALS_LIMIT = { default: { ttl: MINUTE_MS, limit: 10 } };

/** For the relay test, which makes the server connect to an address the user chooses. */
export const RELAY_TEST_LIMIT = { default: { ttl: MINUTE_MS, limit: 30 } };
