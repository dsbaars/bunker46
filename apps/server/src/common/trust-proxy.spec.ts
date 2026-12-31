import { FastifyAdapter } from '@nestjs/platform-fastify';
import { serverEnvSchema } from '@bunker46/config';
import { afterEach, describe, expect, it } from 'vitest';

/** The client IP that main.ts would see, and that the rate limits count by. */
describe('client IP with TRUST_PROXY', () => {
  let adapter: FastifyAdapter;
  afterEach(() => adapter.close());

  async function clientIp(TRUST_PROXY: string, remoteAddress: string, forwardedFor: string) {
    const env = serverEnvSchema.parse({
      DATABASE_URL: 'postgresql://localhost:5432/test',
      JWT_SECRET: 'a'.repeat(32),
      ENCRYPTION_KEY: 'b'.repeat(32),
      TRUST_PROXY,
    });
    adapter = new FastifyAdapter({ trustProxy: env.TRUST_PROXY });
    const app = adapter.getInstance();
    app.get('/ip', (req) => req.ip);
    const res = await app.inject({
      url: '/ip',
      remoteAddress,
      headers: { 'x-forwarded-for': forwardedFor },
    });
    return res.body;
  }

  it.each([
    ['behind one proxy', '198.51.100.1'],
    ['behind two proxies', '198.51.100.1, 172.18.0.5'],
    ['with an address made up by the client', '1.2.3.4, 198.51.100.1, 172.18.0.5'],
    ['with a private address made up by the client', '10.0.0.1, 198.51.100.1, 172.18.0.5'],
  ])('is the address that reached the first proxy, %s', async (_name, forwardedFor) => {
    expect(await clientIp('true', '172.18.0.2', forwardedFor)).toBe('198.51.100.1');
  });

  it('is the last address that is not in the given list', async () => {
    const chain = '1.2.3.4, 198.51.100.1, 203.0.113.7';
    expect(await clientIp('uniquelocal,203.0.113.7', '172.18.0.2', chain)).toBe('198.51.100.1');
  });

  it('is the peer address when the peer is not a trusted proxy', async () => {
    expect(await clientIp('true', '198.51.100.1', '1.2.3.4')).toBe('198.51.100.1');
    expect(await clientIp('false', '172.18.0.2', '1.2.3.4')).toBe('172.18.0.2');
  });
});
