import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api } from './api';
import { ApiError } from './errors';
import { $auth } from '@/stores/auth';

const mockFetch = vi.fn();

describe('ApiClient', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mockFetch);
    $auth.set({
      accessToken: 'test-token',
      user: null,
      requiresTotp: false,
    });
  });

  it('should add Authorization header when authenticated', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) });
    await api.get('/users/me');
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/users/me',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
      }),
    );
  });

  it('should return parsed JSON on get', async () => {
    const data = { id: '1', name: 'test' };
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(data) });
    const result = await api.get<{ id: string; name: string }>('/users/me');
    expect(result).toEqual(data);
  });

  it('should throw the status and code of a failed request', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ message: 'Not allowed', code: 'REGISTRATION_DISABLED' }),
    });
    await expect(api.get('/users/me')).rejects.toMatchObject({
      message: 'Not allowed',
      status: 403,
      code: 'REGISTRATION_DISABLED',
    });
  });

  it('should throw status 0 when the server cannot be reached', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Load failed'));
    const error = await api.delete('/connections/1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0 });
  });

  it('should send body and Content-Type on post', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) });
    await api.post('/users', { name: 'x' });
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/users',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: 'x' }),
      }),
    );
  });

  describe('when the access token has expired', () => {
    const refused = { ok: false, status: 401, json: async () => ({ message: 'Unauthorized' }) };
    const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    const sent = () =>
      mockFetch.mock.calls.map(([url, init]) => [url, init.headers?.Authorization, init.body]);

    beforeEach(() => {
      mockFetch.mockReset();
    });

    it('renews it and sends the request again', async () => {
      mockFetch
        .mockResolvedValueOnce(refused)
        .mockResolvedValueOnce(answer({ accessToken: 'new-token' }))
        .mockResolvedValueOnce(answer({ id: 1 }));
      expect(await api.post('/keys', { a: 1 })).toEqual({ id: 1 });
      expect(sent()).toEqual([
        ['/api/keys', 'Bearer test-token', '{"a":1}'],
        ['/api/auth/refresh', undefined, undefined],
        ['/api/keys', 'Bearer new-token', '{"a":1}'],
      ]);
    });

    it('renews it once for requests that fail together', async () => {
      mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
        if (url === '/api/auth/refresh') return answer({ accessToken: 'new-token' });
        const { Authorization } = init.headers as Record<string, string>;
        return Authorization === 'Bearer new-token' ? answer({}) : refused;
      });
      await Promise.all([api.get('/a'), api.get('/b'), api.get('/c')]);
      expect(sent().filter(([url]) => url === '/api/auth/refresh')).toHaveLength(1);
    });

    it('gives the error when the session is over, and sends nothing twice', async () => {
      mockFetch.mockResolvedValue(refused);
      await expect(api.get('/keys')).rejects.toMatchObject({ status: 401 });
      expect(sent().map(([url]) => url)).toEqual([
        '/api/keys',
        '/api/auth/refresh',
        '/api/auth/refresh',
      ]);
      expect($auth.get()).toMatchObject({ accessToken: null, expired: true });
    });

    it('does not renew for a wrong password, or before the second factor', async () => {
      const wrong = { message: 'Wrong', code: 'CURRENT_PASSWORD_INCORRECT' };
      mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => wrong });
      await expect(api.delete('/auth/totp', { password: 'x' })).rejects.toMatchObject(wrong);
      $auth.set({ accessToken: 'partial', user: null, requiresTotp: true });
      mockFetch.mockResolvedValueOnce(refused);
      await expect(api.post('/auth/totp/verify', { code: '1' })).rejects.toThrow('Unauthorized');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect($auth.get().accessToken).toBe('partial');
    });
  });
});
