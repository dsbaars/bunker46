import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as nip44 from 'nostr-tools/nip44';
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import { BunkerService } from './bunker.service.js';
import type { RelayStatusService } from './relay-status.service.js';
import { makeKey, TestRelay } from '../../test/test-relay.js';
import type { BunkerRpcHandler } from './bunker-rpc.handler.js';
import type { EncryptionService } from '../common/crypto/encryption.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

// The SSRF filter rejects ws://127.0.0.1, where the test relays run.
vi.mock('@bunker46/shared-types', async (original) => ({
  ...(await original<typeof import('@bunker46/shared-types')>()),
  SafeRelayUrlSchema: { safeParse: () => ({ success: true }) },
}));

/** A row of `nsec_keys` with what the service selects along with it. */
function keyRow(
  key: { pubkey: string; hex: string },
  options: { userId?: string; relays?: string[]; own?: string[]; share?: boolean } = {},
) {
  return {
    userId: options.userId ?? 'u1',
    publicKey: key.pubkey,
    encryptedNsec: key.hex,
    connections: [{ relays: options.relays ?? [] }],
    user: {
      shareRelayConnections: options.share ?? true,
      relayConfigs: (options.own ?? []).map((url) => ({ url })),
    },
  };
}

describe('BunkerService relay connections', () => {
  let relay: TestRelay;
  let service: BunkerService;
  const handleRequest = vi.fn();
  const findFirst = vi.fn();
  const record = vi.fn();
  let stored: ReturnType<typeof keyRow>[] = [];
  const findMany = vi.fn(
    async ({ where }: { where?: { userId?: string; publicKey?: { in: string[] } } }) =>
      stored.filter(
        (row) =>
          (!where?.userId || row.userId === where.userId) &&
          (!where?.publicKey || where.publicKey.in.includes(row.publicKey)),
      ),
  );

  async function start(strict: boolean, extraRelays: string[] = []) {
    relay = await TestRelay.start(strict);
    service = new BunkerService(
      { handleRequest } as unknown as BunkerRpcHandler,
      {
        nsecKey: { findFirst, findMany },
        relayConfig: { findMany: vi.fn().mockResolvedValue([]) },
      } as unknown as PrismaService,
      { decrypt: (value: string) => value } as unknown as EncryptionService,
      { record } as unknown as RelayStatusService,
      [relay.url, ...extraRelays],
    );
  }

  const subscribed = (...pubkeys: string[]) =>
    vi.waitFor(() => {
      for (const p of pubkeys) expect(relay.subscriptions(p)).toHaveLength(1);
    });
  const runWatchdog = () => (service as unknown as { checkConnections(): void }).checkConnections();

  function ping(signer: string, client = makeKey(), ageSeconds = 0) {
    const key = nip44.v2.utils.getConversationKey(client.sk, signer);
    return finalizeEvent(
      {
        kind: 24133,
        created_at: Math.floor(Date.now() / 1000) - ageSeconds,
        tags: [['p', signer]],
        content: nip44.v2.encrypt(JSON.stringify({ id: '1', method: 'ping', params: [] }), key),
      },
      client.sk,
    );
  }

  beforeEach(() => {
    handleRequest.mockReset().mockResolvedValue({ id: '1', result: 'pong' });
    findFirst.mockReset();
    findMany.mockClear();
    record.mockReset().mockResolvedValue(undefined);
    stored = [];
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    await relay.close();
  });

  it('logs in and answers requests on a relay that requires AUTH', async () => {
    await start(true);
    const signer = makeKey();
    service.startListeningForKey(signer.pubkey, signer.hex, []);
    await vi.waitFor(() => expect(relay.subscriptions(signer.pubkey)).toHaveLength(1));

    const [auth] = relay.auths;
    expect(verifyEvent(auth!)).toBe(true);
    expect(auth).toMatchObject({ kind: 22242, pubkey: signer.pubkey });
    expect(auth!.tags).toContainEqual(['challenge', 'challenge']);

    relay.deliver(ping(signer.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(1));
    expect(relay.published[0]!.pubkey).toBe(signer.pubkey);
  });

  it('ignores requests that are not recent, which a relay may deliver again after a restart', async () => {
    await start(false);
    const signer = makeKey();
    service.startListeningForKey(signer.pubkey, signer.hex, []);
    await subscribed(signer.pubkey);
    const since = Math.floor(Date.now() / 1000) - 600;
    expect(Math.abs((relay.filters[0]!['since'] as number) - since)).toBeLessThan(5);

    // Delivered in this order, so the last one shows that the others have been looked at.
    relay.deliver(ping(signer.pubkey, makeKey(), 620));
    relay.deliver(ping(signer.pubkey, makeKey(), -620));
    const slowClock = makeKey();
    relay.deliver(ping(signer.pubkey, slowClock, 580));
    await vi.waitFor(() => expect(relay.published).toHaveLength(1));
    expect(handleRequest).toHaveBeenCalledOnce();
    expect(handleRequest.mock.calls[0]![0]).toBe(slowClock.pubkey);
  });

  it('offers a client its own relays and those of its user, without duplicates', async () => {
    await start(false);
    const setRelayLookup = vi.fn();
    Object.assign((service as unknown as { rpcHandler: object }).rpcHandler, {
      setPendingSecretLookup: vi.fn(),
      setRelayLookup,
    });
    await service.onModuleInit();
    const lookup = setRelayLookup.mock.calls[0]![0] as (
      u: string,
      r: string[],
    ) => Promise<string[]>;
    expect(await lookup('u1', ['wss://own.example', `${relay.url}/`])).toEqual([
      'wss://own.example',
      relay.url,
    ]);
  });

  it('logs every signer key in as itself', async () => {
    await start(true);
    const keys = [makeKey(), makeKey()];
    for (const k of keys) service.startListeningForKey(k.pubkey, k.hex, []);
    for (const k of keys)
      await vi.waitFor(() => expect(relay.subscriptions(k.pubkey)).toHaveLength(1));
    expect(relay.auths.map((e) => e.pubkey).sort()).toEqual(keys.map((k) => k.pubkey).sort());
  });

  it('does not log in on a relay that offers AUTH without requiring it', async () => {
    await start(false);
    const signer = makeKey();
    service.startListeningForKey(signer.pubkey, signer.hex, []);
    await vi.waitFor(() => expect(relay.subscriptions(signer.pubkey)).toHaveLength(1));
    relay.deliver(ping(signer.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(1));
    expect(relay.auths).toEqual([]);
  });

  it('handles a request once after the subscription was replaced', async () => {
    await start(true);
    const signer = makeKey();
    service.startListeningForKey(signer.pubkey, signer.hex, []);
    await vi.waitFor(() => expect(relay.subscriptions(signer.pubkey)).toHaveLength(1));

    const replaced = [...relay.clients].find((c) => c.authedAs === signer.pubkey);
    expect(replaced).toBeDefined();

    // Make the watchdog see a dropped connection, so it replaces the subscription.
    vi.spyOn(service.getPool(signer.pubkey), 'listConnectionStatus').mockReturnValue(new Map());
    runWatchdog();
    // The subscription opened after the login must not survive on the relay.
    await vi.waitFor(() => {
      expect(relay.clients).not.toContain(replaced);
      expect(relay.subscriptions(signer.pubkey)).toHaveLength(1);
    });
    relay.deliver(ping(signer.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(1));
    expect(handleRequest).toHaveBeenCalledOnce();
  });

  it('drops the logged-in connection when a key stops listening', async () => {
    await start(true);
    const signer = makeKey();
    service.startListeningForKey(signer.pubkey, signer.hex, []);
    await vi.waitFor(() => expect(relay.subscriptions(signer.pubkey)).toHaveLength(1));
    service.stopListeningForKey(signer.pubkey);
    await vi.waitFor(() => expect(relay.subscriptions(signer.pubkey)).toEqual([]));
  });

  it('logs in to publish a nostrconnect response', async () => {
    await start(true);
    const signer = makeKey();
    findFirst.mockResolvedValue({
      publicKey: signer.pubkey,
      encryptedNsec: signer.hex,
      userId: 'u1',
      user: { shareRelayConnections: true },
    });
    await service.sendConnectResponse('k1', 'u1', makeKey().pubkey, 'secret', []);
    expect(relay.published.map((e) => e.pubkey)).toEqual([signer.pubkey]);
  });

  it('shares one connection between keys', async () => {
    await start(false);
    const keys = [makeKey(), makeKey(), makeKey()];
    for (const k of keys) service.startListeningForKey(k.pubkey, k.hex, []);
    await subscribed(...keys.map((k) => k.pubkey));
    expect(relay.clients.size).toBe(1);

    for (const k of keys) relay.deliver(ping(k.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(3));
    expect(relay.published.map((e) => e.pubkey).sort()).toEqual(keys.map((k) => k.pubkey).sort());
    expect(relay.clients.size).toBe(1);
  });

  it('keeps serving the other keys on a shared connection when one stops', async () => {
    await start(false);
    const [a, b] = [makeKey(), makeKey()];
    for (const k of [a, b]) service.startListeningForKey(k.pubkey, k.hex, []);
    await subscribed(a.pubkey, b.pubkey);
    service.stopListeningForKey(a.pubkey);
    await vi.waitFor(() => expect(relay.subscriptions(a.pubkey)).toEqual([]));
    relay.deliver(ping(b.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(1));
  });

  it('leaves no shared connection open on a relay that requires AUTH', async () => {
    await start(true);
    service.getPool().idleTimeout = 50;
    const keys = [makeKey(), makeKey()];
    for (const k of keys) service.startListeningForKey(k.pubkey, k.hex, []);
    await subscribed(...keys.map((k) => k.pubkey));
    await vi.waitFor(() => expect(relay.clients.size).toBe(2));
    expect([...relay.clients].map((c) => c.authedAs).sort()).toEqual(
      keys.map((k) => k.pubkey).sort(),
    );
  });

  it('gives every key its own connection when sharing is off', async () => {
    await start(false);
    const keys = [makeKey(), makeKey()];
    for (const k of keys) service.startListeningForKey(k.pubkey, k.hex, [], false);
    await subscribed(...keys.map((k) => k.pubkey));
    for (const k of keys) relay.deliver(ping(k.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(2));
    expect(relay.clients.size).toBe(2);
    expect([...relay.clients].map((c) => c.subs.size)).toEqual([1, 1]);
  });

  it('applies a changed sharing setting to running listeners of that user only', async () => {
    await start(false);
    const [a, b, other] = [makeKey(), makeKey(), makeKey()];
    for (const k of [a, b, other]) service.startListeningForKey(k.pubkey, k.hex, []);
    await subscribed(a.pubkey, b.pubkey, other.pubkey);
    const store = (share: boolean) => {
      stored = [
        keyRow(a, { share }),
        keyRow(b, { share }),
        keyRow(other, { userId: 'u2', share: true }),
      ];
    };
    const perConnection = () => [...relay.clients].map((c) => c.subs.size).sort((x, y) => x - y);

    store(false);
    await service.syncUser('u1');
    await vi.waitFor(() => expect(perConnection()).toEqual([1, 1, 1]));

    store(true);
    await service.syncUser('u1');
    await vi.waitFor(() => expect(perConnection()).toEqual([3]));

    for (const k of [a, b, other]) relay.deliver(ping(k.pubkey));
    await vi.waitFor(() => expect(relay.published).toHaveLength(3));
    expect(handleRequest).toHaveBeenCalledTimes(3);
  });

  it('re-subscribes one key whose subscription the relay ended on a shared connection', async () => {
    await start(false);
    service.getPool().idleTimeout = 50;
    const [a, b] = [makeKey(), makeKey()];
    for (const k of [a, b]) service.startListeningForKey(k.pubkey, k.hex, []);
    await subscribed(a.pubkey, b.pubkey);
    const [client] = relay.clients;
    const idOfB = [...client!.subs].find(([, p]) => p === b.pubkey)![0];

    for (let i = 0; i < 2; i++) {
      relay.endSubscriptions(a.pubkey);
      // The watchdog may come after the idle timeout; until then the connection must count as in use.
      await new Promise((resolve) => setTimeout(resolve, 200));
      runWatchdog();
      await subscribed(a.pubkey);
    }
    expect([...relay.clients]).toEqual([client]);
    expect(client!.subs.has(idOfB)).toBe(true);
  });

  it('handles a request delivered by several relays once', async () => {
    const second = await TestRelay.start(false);
    try {
      await start(false, [second.url]);
      const signer = makeKey();
      service.startListeningForKey(signer.pubkey, signer.hex, []);
      await subscribed(signer.pubkey);
      await vi.waitFor(() => expect(second.subscriptions(signer.pubkey)).toHaveLength(1));
      const event = ping(signer.pubkey);
      relay.deliver(event);
      second.deliver(event);
      await vi.waitFor(() => {
        expect(relay.published).toHaveLength(1);
        expect(second.published).toHaveLength(1);
      });
      expect(handleRequest).toHaveBeenCalledOnce();
    } finally {
      await service.onModuleDestroy();
      await second.close();
    }
  });

  describe('applying stored changes', () => {
    let second: TestRelay;
    beforeEach(async () => {
      second = await TestRelay.start(false);
    });
    afterEach(async () => {
      await service.onModuleDestroy();
      await second.close();
    });
    const onSecond = (pubkey: string, count: number) =>
      vi.waitFor(() => expect(second.subscriptions(pubkey)).toHaveLength(count));

    it('starts and stops listening on relays of a connection', async () => {
      await start(false);
      const key = makeKey();
      stored = [keyRow(key)];
      await service.syncUser('u1');
      await subscribed(key.pubkey);
      const [client] = relay.clients;
      const [subscription] = client!.subs.keys();

      stored = [keyRow(key, { relays: [second.url] })];
      await service.syncUser('u1');
      await onSecond(key.pubkey, 1);

      stored = [keyRow(key)];
      await service.syncUser('u1');
      await onSecond(key.pubkey, 0);
      // The relay that stayed kept its subscription all along.
      expect([...client!.subs.keys()]).toEqual([subscription]);
    });

    it('closes the logged-in connection to a relay that is no longer used', async () => {
      await start(true);
      const key = makeKey();
      stored = [keyRow(key)];
      await service.syncUser('u1');
      await subscribed(key.pubkey);
      stored = [keyRow(key, { own: [second.url] })];
      await service.syncUser('u1');
      await onSecond(key.pubkey, 1);
      await vi.waitFor(() => expect(relay.subscriptions(key.pubkey)).toEqual([]));
    });

    it('keeps the relays of every user that holds the same key', async () => {
      await start(false);
      const key = makeKey();
      stored = [keyRow(key), keyRow(key, { userId: 'u2', own: [second.url] })];
      await service.syncUser('u1');
      await subscribed(key.pubkey);
      await onSecond(key.pubkey, 1);
    });

    it('ignores a stored key whose secret key does not match', async () => {
      await start(false);
      const [key, wrong, alone] = [makeKey(), makeKey(), makeKey()];
      stored = [
        keyRow({ pubkey: key.pubkey, hex: wrong.hex }, { userId: 'u2', own: [second.url] }),
        keyRow(key),
        keyRow({ pubkey: alone.pubkey, hex: 'not a key' }, { userId: 'u2' }),
      ];
      await service.syncKeys();
      await subscribed(key.pubkey);
      expect(second.subscriptions(key.pubkey)).toEqual([]);
      expect(service.isListening(alone.pubkey)).toBe(false);
      // Only the real secret key can decrypt the request and sign the reply.
      relay.deliver(ping(key.pubkey));
      await vi.waitFor(() => expect(relay.published).toHaveLength(1));
      expect(relay.published[0]!.pubkey).toBe(key.pubkey);
    });

    it('stops listening for a deleted key', async () => {
      await start(false);
      const key = makeKey();
      stored = [keyRow(key)];
      await service.syncKeys();
      await subscribed(key.pubkey);
      stored = [];
      await service.syncKeys([key.pubkey]);
      expect(service.isListening(key.pubkey)).toBe(false);
      await vi.waitFor(() => expect(relay.subscriptions(key.pubkey)).toEqual([]));
    });

    it('ends with the last change when changes follow each other quickly', async () => {
      await start(false);
      const key = makeKey();
      stored = [keyRow(key, { relays: [second.url] })];
      // The first read is slow and still sees the old relays.
      const old = stored;
      findMany
        .mockResolvedValueOnce(old)
        .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(old), 50)));
      const first = service.syncUser('u1');
      await vi.waitFor(() => expect(findMany).toHaveBeenCalledTimes(2));
      stored = [keyRow(key)];
      await Promise.all([first, service.syncUser('u1')]);
      await subscribed(key.pubkey);
      await onSecond(key.pubkey, 0);
    });

    it('drops the relays of a connection that logged out, after replying', async () => {
      await start(false);
      const key = makeKey();
      stored = [keyRow(key, { relays: [second.url] })];
      await service.syncUser('u1');
      await subscribed(key.pubkey);
      await onSecond(key.pubkey, 1);
      handleRequest.mockResolvedValue({
        id: '1',
        result: 'ack',
        afterReply: async () => void (stored = [keyRow(key)]),
      });
      second.deliver(ping(key.pubkey));
      await vi.waitFor(() => expect(second.published).toHaveLength(1));
      await onSecond(key.pubkey, 0);
    });
  });

  describe('relay status', () => {
    const checkOf = (url: string) =>
      (record.mock.calls.at(-1)?.[0] as { url: string }[]).find((c) => c.url === `${url}/`);

    it('reports a relay the bunker listens on as online', async () => {
      await start(false);
      const key = makeKey();
      service.startListeningForKey(key.pubkey, key.hex, []);
      await subscribed(key.pubkey);
      await vi.waitFor(() => {
        runWatchdog();
        expect(checkOf(relay.url)).toEqual({
          url: `${relay.url}/`,
          online: true,
          requiresAuth: false,
          error: null,
        });
      });
    });

    it('reports a required login', async () => {
      await start(true);
      const key = makeKey();
      service.startListeningForKey(key.pubkey, key.hex, []);
      await subscribed(key.pubkey);
      await vi.waitFor(() => {
        runWatchdog();
        expect(checkOf(relay.url)).toMatchObject({ online: true, requiresAuth: true });
      });
    });

    it('reports why a relay refused the subscription', async () => {
      await start(false);
      relay.refuse = 'restricted: not on the list';
      const key = makeKey();
      service.startListeningForKey(key.pubkey, key.hex, []);
      await vi.waitFor(() => {
        runWatchdog();
        expect(checkOf(relay.url)).toMatchObject({
          online: false,
          error: 'restricted: not on the list',
        });
      });
    });

    it('reports a relay that never answers as offline, until it delivers something', async () => {
      await start(false);
      relay.refuse = 'silent';
      service.getPool().eoseFallbackMs = 50;
      const key = makeKey();
      service.startListeningForKey(key.pubkey, key.hex, []);
      await vi.waitFor(() => expect(relay.subscriptions(key.pubkey)).toHaveLength(1));
      // Outlast the EOSE that nostr-tools makes up itself.
      await new Promise((resolve) => setTimeout(resolve, 150));
      runWatchdog();
      expect(checkOf(relay.url)).toBeUndefined();

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15_000 });
      try {
        runWatchdog();
        expect(checkOf(relay.url)).toMatchObject({
          online: false,
          error: 'no answer from the relay',
        });
        relay.deliver(ping(key.pubkey));
        await vi.waitFor(() => expect(relay.published).toHaveLength(1));
        runWatchdog();
        expect(checkOf(relay.url)).toMatchObject({ online: true, error: null });
      } finally {
        vi.useRealTimers();
      }
    });

    it('reports a relay that cannot be reached', async () => {
      const gone = await TestRelay.start(false);
      const { url } = gone;
      await gone.close();
      await start(false, [url]);
      const key = makeKey();
      service.startListeningForKey(key.pubkey, key.hex, []);
      await vi.waitFor(() => {
        runWatchdog();
        expect(checkOf(url)).toMatchObject({ online: false, error: 'connection failed' });
        expect(checkOf(relay.url)).toMatchObject({ online: true });
      });
      // Let the watchdog's last attempt fail; tearing down a connecting socket makes `ws` throw.
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  });
});
