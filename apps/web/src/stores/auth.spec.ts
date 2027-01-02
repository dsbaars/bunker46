import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useAuthStore, $auth } from './auth';

describe('AuthStore', () => {
  beforeEach(() => {
    $auth.set({ accessToken: null, user: null, requiresTotp: false });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should start unauthenticated', () => {
    const store = useAuthStore();
    expect(store.isAuthenticated).toBe(false);
    expect(store.accessToken).toBeNull();
  });

  it('should set the access token and become authenticated', () => {
    const store = useAuthStore();
    store.setTokens('test-access');
    expect(store.isAuthenticated).toBe(true);
    expect(store.accessToken).toBe('test-access');
  });

  it('should handle TOTP requirement', () => {
    const store = useAuthStore();
    store.setRequiresTotp('partial-token');
    expect(store.requiresTotp).toBe(true);
    expect(store.isAuthenticated).toBe(false);
  });

  it('should clear state on logout and call the server to clear the cookie', async () => {
    const store = useAuthStore();
    store.setTokens('test');
    await store.logout();
    expect(store.isAuthenticated).toBe(false);
    expect(store.accessToken).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    );
  });

  it('restore() recovers a session from the refresh cookie', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        // POST /api/auth/refresh -> access token
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ accessToken: 'fresh' }) })
        // GET /api/users/me -> profile
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ id: 'u1', username: 'bob' }),
        }),
    );
    const store = useAuthStore();
    await store.restore();
    expect(store.accessToken).toBe('fresh');
    expect(store.isAuthenticated).toBe(true);
  });

  it('restore() stays logged out when there is no valid refresh cookie', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const store = useAuthStore();
    await store.restore();
    expect(store.isAuthenticated).toBe(false);
    expect(store.accessToken).toBeNull();
  });

  describe('renewal', () => {
    const MINUTE = 60_000;
    /** A token of 15 minutes, from a server whose clock is a day behind. */
    const token = (sub = 'u1', id = 0) => {
      const iat = Math.floor(Date.now() / 1000) - 86_400;
      return `h.${btoa(JSON.stringify({ sub, id, iat, exp: iat + 900 }))}.s`;
    };
    const answer = (accessToken: string) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ accessToken }),
    });
    const fetchMock = vi.fn();

    beforeEach(() => {
      vi.useFakeTimers();
      fetchMock.mockReset();
      vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => {
      $auth.set({ accessToken: null, user: null, requiresTotp: false });
      vi.useRealTimers();
    });

    it('gets a new token before the old one expires, again and again', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      fetchMock.mockImplementation(async () => answer(token('u1', fetchMock.mock.calls.length)));
      await vi.advanceTimersByTimeAsync(11 * MINUTE);
      expect(fetchMock).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(fetchMock).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(60 * MINUTE);
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(6);
      expect(store.isAuthenticated).toBe(true);
    });

    it('sends one request when several parts of the page ask for it', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      fetchMock.mockResolvedValue(answer(token('u1', 1)));
      expect(await Promise.all([store.renew(), store.renew()])).toEqual([true, true]);
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('stays logged in while the server cannot be reached, and tries again', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      fetchMock
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce({ ok: false, status: 502 })
        .mockResolvedValueOnce(answer(token('u1', 1)));
      expect(await store.renew()).toBe(false);
      expect(store.isAuthenticated).toBe(true);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(store.isAuthenticated).toBe(true);
    });

    it('logs out when the server ended the session, and says so until the next login', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      fetchMock.mockResolvedValue({ ok: false, status: 401 });
      expect(await store.renew()).toBe(false);
      expect([store.isAuthenticated, store.expired]).toEqual([false, true]);
      store.setTokens(token());
      expect(store.expired).toBe(false);
    });

    it('stays logged in when another tab replaced the cookie during the request', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      fetchMock
        .mockResolvedValueOnce({ ok: false, status: 401 })
        .mockResolvedValueOnce(answer(token('u1', 1)));
      expect(await store.renew()).toBe(true);
      expect(store.isAuthenticated).toBe(true);
    });

    it('logs out when another user has logged in in another tab', async () => {
      const store = useAuthStore();
      store.setTokens(token('u1'));
      fetchMock.mockResolvedValue(answer(token('u2')));
      expect(await store.renew()).toBe(false);
      expect([store.accessToken, store.expired]).toEqual([null, true]);
    });

    it('does not log in again with an answer that comes after the logout', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      let respond!: (value: unknown) => void;
      fetchMock.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
      fetchMock.mockResolvedValue({ ok: true });
      const renewal = store.renew();
      const logout = store.logout();
      respond(answer(token('u1', 1)));
      expect(await renewal).toBe(false);
      await logout;
      expect([store.accessToken, store.expired]).toEqual([null, false]);
      // In this order, so that the logout removes the cookie that the renewal has set.
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/auth/refresh',
        '/api/auth/logout',
      ]);
    });

    it('does not renew the token between the password and the second factor', async () => {
      const store = useAuthStore();
      store.setRequiresTotp(token());
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      expect(await store.renew()).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('catches up when the computer wakes up', async () => {
      const store = useAuthStore();
      store.setTokens(token());
      fetchMock.mockResolvedValue(answer(token('u1', 1)));
      vi.setSystemTime(Date.now() + 8 * 60 * MINUTE);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });
});
