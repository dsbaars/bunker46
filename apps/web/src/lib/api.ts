import { useAuthStore } from '../stores/auth.js';
import { ApiError } from './errors.js';

const BASE_URL = '/api';

class ApiClient {
  async get<T>(path: string): Promise<T> {
    return (await this.request('GET', path)).json();
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    return (await this.request('POST', path, body)).json();
  }

  async put<T>(path: string, body: unknown): Promise<T> {
    return (await this.request('PUT', path, body)).json();
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    return (await this.request('PATCH', path, body)).json();
  }

  async delete(path: string, body?: unknown): Promise<void> {
    await this.request('DELETE', path, body);
  }

  private async request(method: string, path: string, body?: unknown): Promise<Response> {
    const auth = useAuthStore();
    const sentToken = auth.accessToken;
    let res = await this.send(method, path, body);
    if (!res.ok) {
      const error = await this.toError(res);
      // Without a code, the server did not accept the access token. It did not look at the rest of the
      // request, so that can be sent again. Errors about a wrong password or code do have a code.
      const tokenRefused = res.status === 401 && !error.code && auth.isAuthenticated;
      // Another request may have renewed the token already.
      const renewed = tokenRefused && (auth.accessToken !== sentToken || (await auth.renew()));
      if (!renewed) throw error;
      res = await this.send(method, path, body);
      if (!res.ok) throw await this.toError(res);
    }
    return res;
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    try {
      return await fetch(`${BASE_URL}${path}`, {
        method,
        headers: this.getHeaders(!!body),
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'include',
      });
    } catch (err) {
      throw new ApiError(err instanceof Error ? err.message : 'Network error', 0);
    }
  }

  private getHeaders(hasBody: boolean): HeadersInit {
    const auth = useAuthStore();
    const headers: HeadersInit = {};
    if (hasBody) headers['Content-Type'] = 'application/json';
    if (auth.accessToken) headers['Authorization'] = `Bearer ${auth.accessToken}`;
    return headers;
  }

  private async toError(res: Response): Promise<ApiError> {
    const body = await res.json().catch(() => ({ message: res.statusText }));
    return new ApiError(body.message || `Request failed: ${res.status}`, res.status, body.code);
  }
}

export const api = new ApiClient();
