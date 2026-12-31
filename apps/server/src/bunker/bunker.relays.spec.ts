import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import * as nip44 from 'nostr-tools/nip44';
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  verifyEvent,
  type Event,
} from 'nostr-tools/pure';
import { WebSocketServer, type WebSocket } from 'ws';
import { BunkerService } from './bunker.service.js';
import type { BunkerRpcHandler } from './bunker-rpc.handler.js';
import type { EncryptionService } from '../common/crypto/encryption.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

type Client = { socket: WebSocket; authedAs?: string; subs: Map<string, string> };

/** Minimal in-process relay. With `strict`, a connection may only act as the pubkey it logged in as. */
class TestRelay {
  readonly server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  readonly clients = new Set<Client>();
  readonly published: Event[] = [];
  readonly auths: Event[] = [];

  constructor(private readonly strict: boolean) {
    this.server.on('connection', (socket) => {
      const client: Client = { socket, subs: new Map() };
      this.clients.add(client);
      socket.on('close', () => this.clients.delete(client));
      socket.on('message', (raw) => this.onMessage(client, JSON.parse(String(raw))));
      send(socket, ['AUTH', 'challenge']);
    });
  }

  get url() {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  subscriptions(pubkey: string) {
    return [...this.clients].flatMap((c) => [...c.subs.values()]).filter((p) => p === pubkey);
  }

  deliver(event: Event) {
    const to = event.tags.find(([t]) => t === 'p')?.[1];
    for (const { socket, subs } of this.clients)
      for (const [id, pubkey] of subs) if (pubkey === to) send(socket, ['EVENT', id, event]);
  }

  /** End a pubkey's subscriptions while its connection stays open. */
  endSubscriptions(pubkey: string) {
    for (const { socket, subs } of this.clients)
      for (const [id, p] of subs)
        if (p === pubkey) {
          subs.delete(id);
          send(socket, ['CLOSED', id, 'error: shutting down idle subscription']);
        }
  }

  private onMessage(client: Client, [type, arg, filter]: [string, never, never]) {
    const allowed = (pubkey: string) => !this.strict || client.authedAs === pubkey;
    if (type === 'AUTH') {
      const event = arg as Event;
      this.auths.push(event);
      client.authedAs = event.pubkey;
      send(client.socket, ['OK', event.id, true, '']);
    } else if (type === 'REQ') {
      const pubkey = (filter as { '#p': string[] })['#p'][0]!;
      if (!allowed(pubkey)) return send(client.socket, ['CLOSED', arg, 'auth-required: log in']);
      client.subs.set(arg, pubkey);
      send(client.socket, ['EOSE', arg]);
    } else if (type === 'CLOSE') {
      client.subs.delete(arg);
    } else if (type === 'EVENT') {
      const event = arg as Event;
      const ok = allowed(event.pubkey);
      if (ok) this.published.push(event);
      send(client.socket, ['OK', event.id, ok, ok ? '' : 'auth-required: log in']);
    }
  }

  async close() {
    for (const { socket } of this.clients) socket.terminate();
    this.server.close();
    await once(this.server, 'close');
  }
}

function send(socket: WebSocket, message: unknown[]) {
  socket.send(JSON.stringify(message));
}

function makeKey() {
  const sk = generateSecretKey();
  return { sk, hex: bytesToHex(sk), pubkey: getPublicKey(sk) };
}

describe('BunkerService relay connections', () => {
  let relay: TestRelay;
  let service: BunkerService;
  const handleRequest = vi.fn();
  const findFirst = vi.fn();
  const findMany = vi.fn();

  async function start(strict: boolean, extraRelays: string[] = []) {
    relay = new TestRelay(strict);
    await once(relay.server, 'listening');
    // Passed as default relays: SafeRelayUrlSchema rejects ws://127.0.0.1 as a per-key relay.
    service = new BunkerService(
      { handleRequest } as unknown as BunkerRpcHandler,
      {
        nsecKey: { findFirst, findMany },
        relayConfig: { findMany: vi.fn().mockResolvedValue([]) },
      } as unknown as PrismaService,
      { decrypt: (value: string) => value } as unknown as EncryptionService,
      [relay.url, ...extraRelays],
    );
  }

  const subscribed = (...pubkeys: string[]) =>
    vi.waitFor(() => {
      for (const p of pubkeys) expect(relay.subscriptions(p)).toHaveLength(1);
    });
  const runWatchdog = () => (service as unknown as { checkConnections(): void }).checkConnections();

  function ping(signer: string, client = makeKey()) {
    const key = nip44.v2.utils.getConversationKey(client.sk, signer);
    return finalizeEvent(
      {
        kind: 24133,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', signer]],
        content: nip44.v2.encrypt(JSON.stringify({ id: '1', method: 'ping', params: [] }), key),
      },
      client.sk,
    );
  }

  beforeEach(() => {
    handleRequest.mockReset().mockResolvedValue({ id: '1', result: 'pong' });
    findFirst.mockReset();
    findMany.mockReset();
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

    // Make the watchdog see a dropped connection, so it replaces the subscription.
    vi.spyOn(service.getPool(signer.pubkey), 'listConnectionStatus').mockReturnValue(new Map());
    runWatchdog();
    // The pre-restart subscription survives on the relay; only the new one may handle requests.
    await vi.waitFor(() => expect(relay.subscriptions(signer.pubkey)).toHaveLength(2));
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
    findMany.mockResolvedValue([{ publicKey: a.pubkey }, { publicKey: b.pubkey }]);
    const perConnection = () => [...relay.clients].map((c) => c.subs.size).sort((x, y) => x - y);

    await service.setConnectionSharing('u1', false);
    await vi.waitFor(() => expect(perConnection()).toEqual([1, 1, 1]));
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u1' } }));

    await service.setConnectionSharing('u1', true);
    // The two connections left behind carry nothing and close after the pool's idle timeout.
    await vi.waitFor(() => expect(perConnection()).toEqual([0, 0, 3]));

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
    const second = new TestRelay(false);
    await once(second.server, 'listening');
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
});
