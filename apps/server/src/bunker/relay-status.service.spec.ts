import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { RelayStatusService } from './relay-status.service.js';
import { makeKey, TestRelay } from '../../test/test-relay.js';

// The SSRF filter rejects ws://127.0.0.1, where the test relays run.
vi.mock('@bunker46/shared-types', async (original) => ({
  ...(await original<typeof import('@bunker46/shared-types')>()),
  SafeRelayUrlSchema: { safeParse: () => ({ success: true }) },
}));

describe('RelayStatusService', () => {
  const upsert = vi.fn();
  const findMany = vi.fn();
  const service = new RelayStatusService({
    relayStatus: { upsert, findMany },
  } as unknown as PrismaService);

  beforeEach(() => {
    upsert.mockReset();
    findMany.mockReset();
  });

  describe('test', () => {
    let relay: TestRelay;
    afterEach(async () => {
      await vi.waitFor(() => expect(relay.clients.size).toBe(0));
      await relay.close().catch(() => undefined);
    });

    it('is online when the relay accepts the subscription', async () => {
      relay = await TestRelay.start(false);
      expect(await service.test(relay.url, makeKey().sk)).toEqual({
        url: relay.url,
        online: true,
        requiresAuth: false,
        error: null,
      });
      expect(relay.auths).toEqual([]);
    });

    it('logs in as the given key when the relay requires it', async () => {
      relay = await TestRelay.start(true);
      const key = makeKey();
      expect(await service.test(relay.url, key.sk)).toMatchObject({
        online: true,
        requiresAuth: true,
      });
      expect(relay.auths.map((e) => e.pubkey)).toEqual([key.pubkey]);
    });

    it('is offline when the relay accepts the connection but refuses the subscription', async () => {
      relay = await TestRelay.start(false);
      relay.refuse = `restricted: ${'x'.repeat(500)}`;
      const result = await service.test(relay.url, makeKey().sk);
      expect(result.online).toBe(false);
      expect(result.error).toMatch(/^restricted: x+$/);
      expect(result.error).toHaveLength(300);
    });

    it('is offline when the relay never answers', async () => {
      relay = await TestRelay.start(false);
      relay.refuse = 'silent';
      expect(await service.test(relay.url, makeKey().sk, 200)).toMatchObject({
        online: false,
        error: 'no answer from the relay',
      });
    });

    it('is offline when the relay cannot be reached', async () => {
      relay = await TestRelay.start(false);
      const { url } = relay;
      await relay.close();
      expect(await service.test(url, makeKey().sk)).toMatchObject({
        online: false,
        error: 'connection failed',
      });
    });
  });

  it('keeps the last time online when a relay goes offline', async () => {
    const check = { url: 'wss://relay.example.com', requiresAuth: false };
    await service.record([
      { ...check, online: true, error: null },
      { ...check, online: false, error: 'connection failed' },
    ]);
    const [online, offline] = upsert.mock.calls.map(([args]) => args);
    expect(online.where).toEqual({ url: 'wss://relay.example.com/' });
    expect(online.update.lastOnline).toEqual(online.update.lastCheck);
    expect(offline.update).not.toHaveProperty('lastOnline');
    expect(offline.update).toMatchObject({ online: false, error: 'connection failed' });
  });

  it('lists statuses under the URL as given, including relays never checked', async () => {
    const at = new Date('2026-12-31T12:00:00Z');
    findMany.mockResolvedValue([
      { url: 'wss://a.example/', online: false, error: 'x', requiresAuth: true, lastCheck: at },
    ]);
    expect(await service.list(['wss://a.example', 'wss://b.example'])).toEqual([
      {
        url: 'wss://a.example',
        online: false,
        requiresAuth: true,
        error: 'x',
        lastCheck: at.toISOString(),
        lastOnline: null,
      },
      {
        url: 'wss://b.example',
        online: null,
        requiresAuth: false,
        error: null,
        lastCheck: null,
        lastOnline: null,
      },
    ]);
  });
});
