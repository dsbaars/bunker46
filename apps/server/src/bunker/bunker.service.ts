import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  finalizeEvent,
  getPublicKey,
  type EventTemplate,
  type VerifiedEvent,
} from 'nostr-tools/pure';
import { hexToBytes } from '@noble/hashes/utils.js';
import * as nip44 from 'nostr-tools/nip44';
import * as nip04 from 'nostr-tools/nip04';
import { BunkerRpcHandler, sanitizeMethodName } from './bunker-rpc.handler.js';
import {
  Nip46RequestSchema,
  SafeRelayUrlSchema,
  type Nip46Response,
  type PermissionDescriptor,
} from '@bunker46/shared-types';
import { NOSTR_CONSTANTS, NOSTR_DEFAULT_RELAYS_INJECTION_TOKEN } from '@bunker46/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { EncryptionService } from '../common/crypto/encryption.service.js';
import { RelayPool } from './relay-pool.js';
import { RelayStatusService, type RelayCheck } from './relay-status.service.js';
import { normalizeURL } from 'nostr-tools/utils';

/** A signer key's subscription on one relay. */
interface RelaySubscription {
  startedAt: number;
  /** The relay has answered the subscription, with EOSE or an event. */
  open: boolean;
  /** Why the relay ended the subscription, once it has. */
  closedReason?: string;
  close: () => void;
}

interface ActiveListener {
  relays: string[];
  /** Decrypted signer nsec (hex), kept so the watchdog can re-subscribe on disconnect. */
  nsecHex: string;
  /** Use the connections shared with other keys, except on relays that require a login. */
  share: boolean;
  /** Ids of recently handled events: every relay may deliver the same request. */
  seen: Set<string>;
  /** Keyed by normalized relay URL. */
  subs: Map<string, RelaySubscription>;
}

const MAX_SEEN_EVENTS = 10_000;

/** A relay that has not answered a subscription by then is reported as offline. */
const RELAY_ANSWER_TIMEOUT_MS = 10_000;

/** Key of the pool in `pools` that signer keys share. */
const SHARED_POOL = 'shared';

/** Drop URLs that name the same relay, e.g. with and without a trailing slash. */
const uniqueRelays = (urls: string[]) => [
  ...new Map(urls.map((url) => [normalizeURL(url), url])).values(),
];

function isKeyPair(nsecHex: string, publicKey: string): boolean {
  try {
    return getPublicKey(hexToBytes(nsecHex)) === publicKey;
  } catch {
    return false;
  }
}

const nowInSeconds = () => Math.floor(Date.now() / 1000);

const isAuthRequired = (reason: string) => reason.startsWith('auth-required:');

export interface PendingSecretInfo {
  userId: string;
  nsecKeyId: string;
  name: string;
  /** Operator-chosen granted permissions to seed the auto-created connection with (bunker:// flow). */
  permissions?: PermissionDescriptor[];
}

@Injectable()
export class BunkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BunkerService.name);
  /**
   * The shared pool, plus a pool per signer key that needs connections of its own: when its user
   * turned sharing off, or on relays that require a NIP-42 login. A login is for one pubkey and
   * nostr-tools keeps one per connection, so on a shared connection a second key would ride on the
   * first one's login and be refused by relays that check the identity. Never log in on the shared pool.
   */
  private readonly pools = new Map<string, RelayPool>();
  /** Relays (normalized URLs) that have asked for a login since startup. */
  private readonly authRelays = new Set<string>();
  private activeListeners = new Map<string, ActiveListener>();
  private pendingSecrets = new Map<string, PendingSecretInfo>();
  private watchdogHandle?: ReturnType<typeof setInterval>;
  /** The last listener sync, so that syncs run one at a time and the last one sees every change. */
  private syncing: Promise<void> = Promise.resolve();

  constructor(
    private readonly rpcHandler: BunkerRpcHandler,
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly relayStatus: RelayStatusService,
    @Inject(NOSTR_DEFAULT_RELAYS_INJECTION_TOKEN)
    private readonly defaultRelays: string[],
  ) {}

  async onModuleInit() {
    this.logger.log('Bunker service initializing – resuming relay listeners...');

    this.rpcHandler.setPendingSecretLookup((signerPubkey, secret) => {
      return this.consumePendingSecret(signerPubkey, secret);
    });
    this.rpcHandler.setRelayLookup((userId, connectionRelays) =>
      this.relaysForConnection(userId, connectionRelays),
    );

    await this.syncKeys();
    this.logger.log(`Resumed listeners for ${this.activeListeners.size} nsec key(s)`);
    this.startConnectionWatchdog();
  }

  async onModuleDestroy() {
    if (this.watchdogHandle) {
      clearInterval(this.watchdogHandle);
      this.watchdogHandle = undefined;
    }
    for (const [pubkey, listener] of this.activeListeners) {
      for (const sub of listener.subs.values()) sub.close();
      this.logger.debug(`Stopped listener for ${pubkey.slice(0, 12)}...`);
    }
    this.activeListeners.clear();
    for (const pool of this.pools.values()) pool.destroy();
    this.pools.clear();
  }

  /**
   * Periodically verify every active listener still has live relay connections
   * and re-subscribe the ones that dropped. nostr-tools' own `enableReconnect`
   * gives up when a socket dies with an `error` event (it sets `skipReconnection`
   * and removes the relay from the pool), so without this the listener stays dead
   * until the process restarts. This watchdog makes recovery automatic.
   */
  private startConnectionWatchdog() {
    if (this.watchdogHandle) return;
    this.watchdogHandle = setInterval(
      () => this.checkConnections(),
      NOSTR_CONSTANTS.RELAY_WATCHDOG_INTERVAL_MS,
    );
    // Don't let the watchdog keep the event loop alive on its own.
    this.watchdogHandle.unref?.();
    this.logger.log(
      `Relay connection watchdog started (every ${NOSTR_CONSTANTS.RELAY_WATCHDOG_INTERVAL_MS / 1000}s)`,
    );
  }

  private checkConnections() {
    const checks = new Map<string, RelayCheck>();
    for (const [pubkey, listener] of this.activeListeners) {
      const dead = listener.relays.filter((url) => {
        const relay = normalizeURL(url);
        // A relay can end one key's subscription while the shared connection stays up for the others.
        const sub = listener.subs.get(relay);
        const connected =
          this.poolFor(pubkey, listener.share, url).listConnectionStatus().get(relay) === true;
        const alive = connected && sub?.closedReason === undefined;
        // Still being set up: nothing to report yet.
        const settled =
          !sub ||
          sub.open ||
          sub.closedReason !== undefined ||
          Date.now() - sub.startedAt > RELAY_ANSWER_TIMEOUT_MS;
        const online = alive && sub?.open === true;
        // A relay counts as online when at least one key can listen there.
        if (settled && !checks.get(relay)?.online) {
          checks.set(relay, {
            url: relay,
            online,
            requiresAuth: this.authRelays.has(relay),
            error: online
              ? null
              : sub?.closedReason || (connected ? 'no answer from the relay' : 'connection lost'),
          });
        }
        return !alive;
      });
      if (dead.length === 0) continue;

      this.logger.warn(
        `Relay(s) disconnected for ${pubkey.slice(0, 12)}...: ${dead.join(', ')} – re-subscribing`,
      );
      for (const url of dead) this.subscribeToRelay(pubkey, listener, url);
    }
    this.relayStatus
      .record([...checks.values()])
      .catch((err) => this.logger.warn(`Failed to record relay status: ${err}`));
  }

  registerPendingSecret(signerPubkey: string, secret: string, info: PendingSecretInfo) {
    const key = `${signerPubkey}:${secret}`;
    this.pendingSecrets.set(key, info);
    setTimeout(() => this.pendingSecrets.delete(key), 10 * 60 * 1000);
    this.logger.debug(`Registered pending secret for ${signerPubkey.slice(0, 12)}...`);
  }

  consumePendingSecret(signerPubkey: string, secret: string): PendingSecretInfo | undefined {
    const key = `${signerPubkey}:${secret}`;
    const info = this.pendingSecrets.get(key);
    if (info) this.pendingSecrets.delete(key);
    return info;
  }

  getPendingSecretCount(): number {
    return this.pendingSecrets.size;
  }

  private async getBaseRelayUrlsForUser(userId: string): Promise<string[]> {
    const configured = await this.prisma.relayConfig.findMany({
      where: { userId },
      select: { url: true },
      orderBy: { createdAt: 'asc' },
    });
    return configured.length > 0 ? configured.map((r) => r.url) : [...this.defaultRelays];
  }

  /**
   * The relays where the signer listens for a connection: its own and those of its user. Relays that
   * only belong to other connections are left out, because they are none of this client's business.
   */
  private async relaysForConnection(userId: string, connectionRelays: string[]): Promise<string[]> {
    const relays = [...connectionRelays, ...(await this.getBaseRelayUrlsForUser(userId))];
    return uniqueRelays(relays.filter((url) => SafeRelayUrlSchema.safeParse(url).success));
  }

  /** Apply changed settings or connections of a user to their running listeners. */
  async syncUser(userId: string): Promise<void> {
    const keys = await this.prisma.nsecKey.findMany({
      where: { userId },
      select: { publicKey: true },
    });
    await this.syncKeys(keys.map((k) => k.publicKey));
  }

  /**
   * Make the listeners of the given signer keys (default: all) match the database: each key listens
   * on its user's relays plus those of its connections, and a deleted key stops listening.
   */
  syncKeys(publicKeys?: string[]): Promise<void> {
    const run = this.syncing.then(() => this.applyStoredListeners(publicKeys));
    this.syncing = run.catch(() => undefined);
    return run;
  }

  private async applyStoredListeners(publicKeys?: string[]) {
    const nsecKeys = await this.prisma.nsecKey.findMany({
      where: publicKeys && { publicKey: { in: publicKeys } },
      include: {
        connections: {
          where: { status: { in: ['ACTIVE', 'PENDING'] } },
          select: { relays: true },
        },
        user: {
          select: {
            shareRelayConnections: true,
            relayConfigs: { select: { url: true }, orderBy: { createdAt: 'asc' } },
          },
        },
      },
    });

    // Several users can hold the same key, which has one listener.
    const listeners = new Map<string, { nsecHex: string; relays: string[]; share: boolean }>();
    for (const { publicKey, encryptedNsec, connections, user } of nsecKeys) {
      const nsecHex = this.encryption.decrypt(encryptedNsec);
      // Listeners are keyed by public key, so a row with someone else's would take over that key's
      // listener with the wrong secret. The API refuses such pairs, but older rows may exist.
      if (!isKeyPair(nsecHex, publicKey)) {
        this.logger.warn(
          `Ignoring stored key ${publicKey.slice(0, 12)}...: it is not the lowercase public key of its secret key`,
        );
        continue;
      }
      const own = user.relayConfigs.map((r) => r.url);
      const relays = [
        ...(own.length > 0 ? own : this.defaultRelays),
        ...connections.flatMap((c) => c.relays),
      ];
      const same = listeners.get(publicKey);
      listeners.set(publicKey, {
        nsecHex,
        relays: [...(same?.relays ?? []), ...relays],
        share: (same?.share ?? true) && user.shareRelayConnections,
      });
    }

    for (const [publicKey, { nsecHex, relays, share }] of listeners)
      this.startListeningForKey(publicKey, nsecHex, relays, share);
    for (const publicKey of publicKeys ?? [])
      if (!listeners.has(publicKey)) this.stopListeningForKey(publicKey);
  }

  /** Listen for a signer key on exactly these relays, leaving subscriptions that can stay alone. */
  startListeningForKey(
    signerPubkeyHex: string,
    signerNsecHex: string,
    relays: string[],
    share = true,
  ): void {
    const rawRelays = relays.length > 0 ? relays : [...this.defaultRelays];
    const effectiveRelays = rawRelays.filter((url) => {
      const result = SafeRelayUrlSchema.safeParse(url);
      if (!result.success) {
        this.logger.warn(`Skipping unsafe relay URL (SSRF): ${url.slice(0, 50)}...`);
        return false;
      }
      return true;
    });
    if (effectiveRelays.length === 0) {
      this.logger.warn('No safe relay URLs left after filtering; using defaults');
      effectiveRelays.push(...this.defaultRelays);
    }

    const existing = this.activeListeners.get(signerPubkeyHex);
    const listener: ActiveListener = existing ?? {
      relays: [],
      nsecHex: signerNsecHex,
      share,
      seen: new Set(),
      subs: new Map(),
    };
    this.activeListeners.set(signerPubkeyHex, listener);

    const wanted = uniqueRelays(effectiveRelays);
    const wantedKeys = new Set(wanted.map((url) => normalizeURL(url)));
    const dropped = [...listener.subs.keys()].filter((relay) => !wantedKeys.has(relay));
    // New relays, and those whose connection changes between shared and own.
    const opened = wanted.filter(
      (url) =>
        !listener.subs.has(normalizeURL(url)) ||
        this.usesSharedPool(listener.share, url) !== this.usesSharedPool(share, url),
    );
    listener.relays = wanted;
    listener.share = share;

    for (const relay of dropped) {
      listener.subs.get(relay)?.close();
      listener.subs.delete(relay);
      // See subscribeToRelay. A shared connection closes by itself once no key uses it (idle timeout).
      this.pools.get(signerPubkeyHex)?.close([relay]);
    }
    for (const url of opened) this.subscribeToRelay(signerPubkeyHex, listener, url);

    if (dropped.length > 0 || opened.length > 0) {
      this.logger.log(
        `Listening for NIP-46 on ${wanted.join(', ')} for ${signerPubkeyHex.slice(0, 12)}...`,
      );
    }
  }

  /** (Re)open a listener's subscription on one relay, replacing the one it had there. */
  private subscribeToRelay(signerPubkeyHex: string, listener: ActiveListener, url: string) {
    const relay = normalizeURL(url);
    const previous = listener.subs.get(relay);
    if (previous) {
      previous.close();
      // After a NIP-42 login the pool re-subscribes internally, and closing `previous` does not close
      // that second subscription. Closing the key's own connection, if it has one, does.
      this.pools.get(signerPubkeyHex)?.close([relay]);
    }

    const shared = this.usesSharedPool(listener.share, url);
    // Keeps a replaced subscription from handling requests that were already on their way.
    let active = true;
    const pool = this.poolFor(signerPubkeyHex, listener.share, url);
    const startedAt = Date.now();
    const sub: RelaySubscription = {
      startedAt,
      open: false,
      close: () => {
        active = false;
        // Closing a subscription twice makes nostr-tools count one user too few on the connection,
        // which can idle-close it under the other keys.
        if (sub.closedReason === undefined) poolSub.close();
      },
    };
    listener.subs.set(relay, sub);

    const poolSub = pool.subscribe(
      [url],
      {
        kinds: [NOSTR_CONSTANTS.NIP46_KIND],
        '#p': [signerPubkeyHex],
        // Saves relays from sending what isCurrent refuses anyway. Not enough by itself: it stays the
        // same when the connection is restored later, and a relay may ignore it.
        since: nowInSeconds() - NOSTR_CONSTANTS.REQUEST_MAX_AGE_S,
      },
      {
        onauth: shared
          ? undefined
          : (template) => this.signRelayAuth(template, hexToBytes(listener.nsecHex)),
        alreadyHaveEvent: (id) => listener.seen.has(id),
        onevent: async (event) => {
          if (!active || listener.seen.has(event.id)) return;
          sub.open = true;
          if (!this.isCurrent(event)) return;
          listener.seen.add(event.id);
          if (listener.seen.size > MAX_SEEN_EVENTS) {
            const [oldest] = listener.seen;
            listener.seen.delete(oldest!);
          }
          try {
            await this.handleIncomingEvent(
              event,
              listener.nsecHex,
              signerPubkeyHex,
              listener.relays,
            );
          } catch (err) {
            this.logger.error(`Error handling NIP-46 event: ${err}`);
          }
        },
        oneose: () => {
          if (Date.now() - startedAt < pool.eoseFallbackMs) sub.open = true;
        },
        onclose: ([closed]) => {
          if (!active) return;
          sub.closedReason = closed?.reason ?? '';
          if (shared && isAuthRequired(sub.closedReason)) {
            this.authRelays.add(relay);
            this.subscribeToRelay(signerPubkeyHex, listener, url);
          }
        },
      },
    );
  }

  /** Whether a request is recent. An old one may have been handled before the last restart. */
  private isCurrent(event: { pubkey: string; created_at: number }): boolean {
    const age = nowInSeconds() - event.created_at;
    if (Math.abs(age) <= NOSTR_CONSTANTS.REQUEST_MAX_AGE_S) return true;
    this.logger.warn(
      `Ignoring NIP-46 message from ${event.pubkey.slice(0, 12)}...: dated ${Math.abs(age)}s ${age > 0 ? 'ago' : 'ahead'}. Repeated by a relay, or the client's clock is wrong.`,
    );
    return false;
  }

  stopListeningForKey(signerPubkeyHex: string) {
    const listener = this.activeListeners.get(signerPubkeyHex);
    if (listener) {
      for (const sub of listener.subs.values()) sub.close();
      this.activeListeners.delete(signerPubkeyHex);
      this.pools.get(signerPubkeyHex)?.destroy();
      this.pools.delete(signerPubkeyHex);
      this.logger.log(`Stopped listener for ${signerPubkeyHex.slice(0, 12)}...`);
    }
  }

  isListening(signerPubkeyHex: string): boolean {
    return this.activeListeners.has(signerPubkeyHex);
  }

  getActiveListenerCount(): number {
    return this.activeListeners.size;
  }

  private async handleIncomingEvent(
    event: { pubkey: string; content: string },
    signerNsecHex: string,
    signerPubkeyHex: string,
    relays: string[],
  ) {
    const signerSecretKey = hexToBytes(signerNsecHex);
    const clientPubkey = event.pubkey;

    let decryptedContent: string;
    try {
      const conversationKey = nip44.v2.utils.getConversationKey(signerSecretKey, clientPubkey);
      decryptedContent = nip44.v2.decrypt(event.content, conversationKey);
    } catch {
      try {
        decryptedContent = await nip04.decrypt(signerSecretKey, clientPubkey, event.content);
      } catch {
        this.logger.warn(`Failed to decrypt NIP-46 message from ${clientPubkey.slice(0, 12)}...`);
        return;
      }
    }

    let payload: unknown;
    try {
      payload = JSON.parse(decryptedContent);
    } catch {
      this.logger.warn(`Failed to parse NIP-46 JSON from ${clientPubkey.slice(0, 12)}...`);
      return;
    }

    const parsed = Nip46RequestSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.warn(`Invalid NIP-46 request schema from ${clientPubkey.slice(0, 12)}...`);
      // Tell the client instead of leaving it to time out. Only for messages that name a method:
      // answering a stray response (id, no method) could make two signers reply to each other forever.
      const { id, method } = (payload ?? {}) as { id?: unknown; method?: unknown };
      if (typeof id === 'string' && typeof method === 'string') {
        await this.sendResponse(clientPubkey, signerSecretKey, relays, sanitizeMethodName(method), {
          id,
          error: 'Invalid request: params must be an array of strings',
        });
      }
      return;
    }

    const methodName = sanitizeMethodName(parsed.data.method);
    this.logger.log(
      `NIP-46 ${methodName} from ${clientPubkey.slice(0, 12)}... (id: ${parsed.data.id})`,
    );

    const { afterReply, ...response } = await this.rpcHandler.handleRequest(
      clientPubkey,
      signerPubkeyHex,
      parsed.data,
      async (eventJson, nsec) => {
        const template = JSON.parse(eventJson);
        const sk = hexToBytes(nsec);
        return JSON.stringify(finalizeEvent(template, sk));
      },
      async (plaintext, thirdParty, nsec) => nip04.encrypt(hexToBytes(nsec), thirdParty, plaintext),
      async (ciphertext, thirdParty, nsec) =>
        nip04.decrypt(hexToBytes(nsec), thirdParty, ciphertext),
      async (plaintext, thirdParty, nsec) => {
        const ck = nip44.v2.utils.getConversationKey(hexToBytes(nsec), thirdParty);
        return nip44.v2.encrypt(plaintext, ck);
      },
      async (ciphertext, thirdParty, nsec) => {
        const ck = nip44.v2.utils.getConversationKey(hexToBytes(nsec), thirdParty);
        return nip44.v2.decrypt(ciphertext, ck);
      },
      (nsec) => getPublicKey(hexToBytes(nsec)),
    );

    await this.sendResponse(clientPubkey, signerSecretKey, relays, methodName, response);
    if (afterReply) {
      await afterReply();
      // The connection may be gone, and with it the need for its relays.
      await this.syncKeys([signerPubkeyHex]);
    }
  }

  /** Encrypt, sign and publish a response. Publish failures are logged, never thrown. */
  private async sendResponse(
    clientPubkey: string,
    signerSecretKey: Uint8Array,
    relays: string[],
    methodName: string,
    response: Nip46Response,
  ) {
    const responseJson = JSON.stringify(response);
    const conversationKey = nip44.v2.utils.getConversationKey(signerSecretKey, clientPubkey);
    const encryptedResponse = nip44.v2.encrypt(responseJson, conversationKey);

    const responseEvent = finalizeEvent(
      {
        kind: NOSTR_CONSTANTS.NIP46_KIND,
        content: encryptedResponse,
        tags: [['p', clientPubkey]],
        created_at: Math.floor(Date.now() / 1000),
      },
      signerSecretKey,
    );

    try {
      const share = this.activeListeners.get(responseEvent.pubkey)?.share ?? true;
      await this.publish(relays, responseEvent, signerSecretKey, share);
      this.logger.log(`NIP-46 response sent for ${methodName} to ${clientPubkey.slice(0, 12)}...`);
    } catch (err) {
      this.logger.error(`Failed to publish NIP-46 response: ${err}`);
    }
  }

  async sendConnectResponse(
    nsecKeyId: string,
    userId: string,
    clientPubkey: string,
    secret: string,
    relays: string[],
  ) {
    // Defense-in-depth (same class as the C1 fix): scope the key lookup to its owner so this method can
    // never sign/publish a NIP-46 response with another user's key.
    const key = await this.prisma.nsecKey.findFirst({
      where: { id: nsecKeyId, userId },
      include: { user: { select: { shareRelayConnections: true } } },
    });
    if (!key) {
      this.logger.error('sendConnectResponse: nsec key not found');
      return;
    }

    const nsecHex = this.encryption.decrypt(key.encryptedNsec);
    const signerSecretKey = hexToBytes(nsecHex);

    const baseRelays = await this.getBaseRelayUrlsForUser(key.userId);
    const effectiveRelays = [...new Set([...relays, ...baseRelays])];

    const responsePayload = JSON.stringify({
      id: crypto.randomUUID(),
      result: secret,
    });

    const conversationKey = nip44.v2.utils.getConversationKey(signerSecretKey, clientPubkey);
    const encryptedResponse = nip44.v2.encrypt(responsePayload, conversationKey);

    const responseEvent = finalizeEvent(
      {
        kind: NOSTR_CONSTANTS.NIP46_KIND,
        content: encryptedResponse,
        tags: [['p', clientPubkey]],
        created_at: Math.floor(Date.now() / 1000),
      },
      signerSecretKey,
    );

    try {
      await this.publish(
        effectiveRelays,
        responseEvent,
        signerSecretKey,
        key.user.shareRelayConnections,
      );
      this.logger.log(
        `Sent nostrconnect response to ${clientPubkey.slice(0, 12)}... on ${effectiveRelays.join(', ')}`,
      );
    } catch (err) {
      this.logger.error(`Failed to publish nostrconnect response: ${err}`);
    }
  }

  /** Publish an event signed by a signer key; resolves once one relay has accepted it. */
  private async publish(
    relays: string[],
    event: VerifiedEvent,
    signerSecretKey: Uint8Array,
    share: boolean,
  ) {
    await Promise.any(
      uniqueRelays(relays).map(async (url) => {
        if (this.usesSharedPool(share, url)) {
          try {
            return await this.getPool().publish([url], event)[0];
          } catch (err) {
            if (!(err instanceof Error && isAuthRequired(err.message))) throw err;
            this.authRelays.add(normalizeURL(url));
          }
        }
        return this.getPool(event.pubkey).publish([url], event, {
          onauth: (template) => this.signRelayAuth(template, signerSecretKey),
        })[0];
      }),
    );
  }

  private usesSharedPool(share: boolean, url: string): boolean {
    return share && !this.authRelays.has(normalizeURL(url));
  }

  private poolFor(signerPubkeyHex: string, share: boolean, url: string): RelayPool {
    return this.usesSharedPool(share, url) ? this.getPool() : this.getPool(signerPubkeyHex);
  }

  /** The shared relay pool, or the own pool of a signer key. Created on first use. */
  getPool(signerPubkeyHex = SHARED_POOL): RelayPool {
    let pool = this.pools.get(signerPubkeyHex);
    if (!pool) {
      pool = new RelayPool({ enablePing: true, enableReconnect: true });
      this.pools.set(signerPubkeyHex, pool);
    }
    return pool;
  }

  /**
   * Signs a NIP-42 AUTH event as the signer key. Used as `onauth`, so it only runs once a relay has
   * refused a request with `auth-required`: relays that merely offer AUTH get no proof of identity.
   */
  private async signRelayAuth(
    template: EventTemplate,
    signerSecretKey: Uint8Array,
  ): Promise<VerifiedEvent> {
    const event = finalizeEvent(template, signerSecretKey);
    const relay = template.tags.find(([name]) => name === 'relay')?.[1];
    if (relay) this.authRelays.add(normalizeURL(relay));
    this.logger.log(`Authenticating to ${relay} as ${event.pubkey.slice(0, 12)}... (NIP-42)`);
    return event;
  }
}
