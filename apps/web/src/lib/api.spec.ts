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
});
