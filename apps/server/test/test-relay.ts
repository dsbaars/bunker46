import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure';
import { WebSocketServer, type WebSocket } from 'ws';

type Client = { socket: WebSocket; authedAs?: string; subs: Map<string, string> };

/** Minimal in-process relay. With `strict`, a connection may only act as the pubkey it logged in as. */
export class TestRelay {
  readonly server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  readonly clients = new Set<Client>();
  readonly published: Event[] = [];
  readonly auths: Event[] = [];
  /** Filters of all subscriptions so far. */
  readonly filters: Record<string, unknown>[] = [];

  /** Refuse every subscription with this reason, or accept it without answering. */
  refuse?: string | 'silent';

  static async start(strict: boolean) {
    const relay = new TestRelay(strict);
    await once(relay.server, 'listening');
    return relay;
  }

  private constructor(private readonly strict: boolean) {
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
      this.filters.push(filter);
      const pubkey = (filter as { '#p': string[] })['#p'][0]!;
      if (this.refuse === 'silent') return void client.subs.set(arg, pubkey);
      if (this.refuse) return send(client.socket, ['CLOSED', arg, this.refuse]);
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

export function send(socket: WebSocket, message: unknown[]) {
  socket.send(JSON.stringify(message));
}

export function makeKey() {
  const sk = generateSecretKey();
  return { sk, hex: bytesToHex(sk), pubkey: getPublicKey(sk) };
}
