import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuthController } from '../auth/auth.controller.js';
import { BunkerController } from '../bunker/bunker.controller.js';
import { UsersController } from '../users/users.controller.js';
import { E2eThrottlerGuard } from './guards/e2e-throttler.guard.js';
import { RATE_LIMITS } from './rate-limits.js';

/**
 * Sends real requests to the controllers, with empty services. The limit is checked before anything
 * else, so the requests do not have to succeed: only a 429 matters here.
 */
describe('rate limits', () => {
  let app: NestFastifyApplication;

  beforeAll(() => {
    vi.stubEnv('NODE_ENV', 'production');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(RATE_LIMITS)],
      controllers: [AuthController, BunkerController, UsersController],
      providers: [{ provide: APP_GUARD, useClass: E2eThrottlerGuard }],
    })
      .useMocker(() => ({}))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  /** How many requests in a row get through before the first 429, up to `max`. */
  async function allowed(method: string, url: string, max: number): Promise<number> {
    for (let count = 0; count < max; count++) {
      const res = await app.inject({ method: method as 'GET', url });
      expect(res.statusCode).not.toBe(404);
      if (res.statusCode === 429) return count;
    }
    return max;
  }

  it.each([
    ['POST', '/api/auth/register'],
    ['POST', '/api/auth/login'],
    ['POST', '/api/auth/totp/verify'],
    ['POST', '/api/auth/totp/recover'],
    ['POST', '/api/auth/totp/enable'],
    ['POST', '/api/auth/totp/recovery-codes'],
    ['DELETE', '/api/auth/totp'],
    ['POST', '/api/auth/passkey/register/options'],
    ['DELETE', '/api/auth/passkey/some-id'],
    ['POST', '/api/auth/passkey/login/options'],
    ['POST', '/api/auth/passkey/login/verify'],
    ['PATCH', '/api/users/me/password'],
  ])('allows 10 requests per minute to %s %s', async (method, url) => {
    expect(await allowed(method, url, 101)).toBe(10);
  });

  it.each([
    ['POST', '/api/auth/refresh'],
    ['GET', '/api/auth/config'],
    ['GET', '/api/users/me'],
    ['GET', '/api/bunker/relays/status'],
  ])('allows 100 requests per minute to %s %s', async (method, url) => {
    expect(await allowed(method, url, 101)).toBe(100);
  });

  it('allows 30 relay tests per minute', async () => {
    expect(await allowed('POST', '/api/bunker/relays/test', 101)).toBe(30);
  });
});
