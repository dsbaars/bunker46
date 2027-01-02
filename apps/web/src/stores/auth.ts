import { atom } from 'nanostores';
import type { UserProfileDto } from '@bunker46/shared-types';

interface AuthState {
  /** Short-lived access token, kept in memory only (never persisted). */
  accessToken: string | null;
  user: UserProfileDto | null;
  requiresTotp: boolean;
  /** The session ended by itself, not because the user logged out. */
  expired?: boolean;
}

const LOGGED_OUT: AuthState = { accessToken: null, user: null, requiresTotp: false };

const $auth = atom<AuthState>(LOGGED_OUT);

async function fetchProfile(accessToken: string): Promise<UserProfileDto | null> {
  try {
    const res = await fetch('/api/users/me', {
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    return res.ok ? ((await res.json()) as UserProfileDto) : null;
  } catch {
    return null;
  }
}

/**
 * Exchange the httpOnly refresh cookie for a fresh access token. The refresh token itself is never
 * accessible to JavaScript; the browser sends the cookie automatically with `credentials: 'include'`.
 * `rejected` means that the session is over, `unavailable` that the server gave no useful answer.
 */
async function requestAccessToken(): Promise<{ accessToken: string } | 'rejected' | 'unavailable'> {
  try {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
    if (res.status === 401) return 'rejected';
    if (!res.ok) return 'unavailable';
    const { accessToken } = (await res.json()) as { accessToken?: string };
    return accessToken ? { accessToken } : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

interface TokenClaims {
  sub?: string;
  iat?: number;
  exp?: number;
}

/** What the server wrote in an access token. Only used for planning, so it is not verified. */
function claimsOf(accessToken: string): TokenClaims {
  try {
    const payload = accessToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)) as TokenClaims;
  } catch {
    return {};
  }
}

/** Renew when this part of the lifetime of an access token has passed. */
const RENEW_AFTER = 0.75;
const RETRY_MS = 30_000;
/** Longest delay that setTimeout supports. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

let renewTimer: ReturnType<typeof setTimeout> | undefined;
let renewAt = Infinity;
let renewal: Promise<boolean> | null = null;

function planRenewal(delay: number) {
  clearTimeout(renewTimer);
  renewAt = Date.now() + delay;
  if (delay < MAX_TIMEOUT_MS) renewTimer = setTimeout(() => void renew(), delay);
}

// Covers every way in which the token changes: login, TOTP, restore, renewal and logout.
$auth.listen(({ accessToken, requiresTotp }, previous) => {
  if (accessToken === previous?.accessToken && requiresTotp === previous.requiresTotp) return;
  clearTimeout(renewTimer);
  renewAt = Infinity;
  // The token between the password and the second factor has no session that can be renewed.
  if (!accessToken || requiresTotp) return;
  const { iat, exp } = claimsOf(accessToken);
  // The difference, and not `exp` itself: the clock of this device can be wrong.
  if (iat && exp) planRenewal((exp - iat) * 1000 * RENEW_AFTER);
});

/**
 * Get a new access token. Returns whether there is one. Without an answer from the server the user
 * stays logged in and it is tried again later; when the server ends the session, they are logged out.
 * Other tabs may do the same at the same time: the server allows that for the refresh token they share.
 */
function renew(): Promise<boolean> {
  renewal ??= doRenew().finally(() => (renewal = null));
  return renewal;
}

async function doRenew(): Promise<boolean> {
  const before = $auth.get();
  if (!before.accessToken || before.requiresTotp) return false;
  const first = await requestAccessToken();
  // Another tab may have replaced the cookie while this request was on its way with the old one.
  const result = first === 'rejected' ? await requestAccessToken() : first;
  const now = $auth.get();
  // Logged out or logged in again in the meantime: this answer is about the previous session.
  if (now.accessToken !== before.accessToken) return !!now.accessToken && !now.requiresTotp;
  if (result === 'unavailable') {
    planRenewal(RETRY_MS);
    return false;
  }
  // Someone else can have logged in in another tab. This one still shows the data of the first user.
  const sameUser =
    result !== 'rejected' && claimsOf(result.accessToken).sub === claimsOf(before.accessToken).sub;
  if (!sameUser) {
    $auth.set({ ...LOGGED_OUT, expired: true });
    return false;
  }
  $auth.set({ ...now, accessToken: result.accessToken });
  return true;
}

// Timers stand still while a computer sleeps, and a request fails while it is offline.
function renewIfDue() {
  if (document.visibilityState === 'visible' && Date.now() >= renewAt) void renew();
}
document.addEventListener('visibilitychange', renewIfDue);
window.addEventListener('online', renewIfDue);

export function useAuthStore() {
  return {
    get accessToken() {
      return $auth.get().accessToken;
    },
    get user() {
      return $auth.get().user;
    },
    get requiresTotp() {
      return $auth.get().requiresTotp;
    },
    get isAuthenticated() {
      return !!$auth.get().accessToken && !$auth.get().requiresTotp;
    },
    get expired() {
      return $auth.get().expired === true;
    },

    setTokens(accessToken: string) {
      $auth.set({ ...$auth.get(), accessToken, requiresTotp: false, expired: false });
    },

    setRequiresTotp(partialToken: string) {
      $auth.set({
        ...$auth.get(),
        accessToken: partialToken,
        requiresTotp: true,
        expired: false,
      });
    },

    setUser(user: UserProfileDto) {
      $auth.set({ ...$auth.get(), user });
    },

    renew,

    async logout() {
      // Clear local state immediately so the UI logs out at once; the server call clears the
      // httpOnly refresh cookie and revokes the session.
      $auth.set(LOGGED_OUT);
      // Otherwise its answer could bring back the cookie that the logout removes.
      await renewal;
      try {
        await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      } catch {
        // ignore network errors on logout
      }
    },

    /** Call when we have a token but no user (e.g. after transient restore failure). */
    async refetchProfileIfMissing() {
      const { accessToken, user } = $auth.get();
      if (!accessToken || user) return;
      const profile = await fetchProfile(accessToken);
      if (profile) $auth.set({ ...$auth.get(), user: profile });
    },

    /**
     * Recover a session on app load from the httpOnly refresh cookie. No tokens are persisted in the
     * browser, so this is the only restore path: refresh -> access token -> profile.
     */
    async restore() {
      const result = await requestAccessToken();
      if (typeof result === 'string') return;
      this.setTokens(result.accessToken);
      const profile = await fetchProfile(result.accessToken);
      if (profile) this.setUser(profile);
    },
  };
}

export { $auth };
