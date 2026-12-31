const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;

/**
 * Counts wrong TOTP codes per user, because the rate limit per IP address does not stop someone who
 * guesses from many addresses. Kept in memory, like the rate limits: the server runs as one process.
 */
export class TotpAttempts {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  isBlocked(userId: string): boolean {
    const entry = this.failures.get(userId);
    if (!entry) return false;
    if (entry.resetAt <= Date.now()) {
      this.failures.delete(userId);
      return false;
    }
    return entry.count >= MAX_FAILURES;
  }

  recordFailure(userId: string): void {
    const now = Date.now();
    const entry = this.failures.get(userId);
    if (entry && entry.resetAt > now) entry.count++;
    else this.failures.set(userId, { count: 1, resetAt: now + WINDOW_MS });
  }

  reset(userId: string): void {
    this.failures.delete(userId);
  }
}
