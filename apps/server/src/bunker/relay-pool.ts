import { SafeRelayUrlSchema } from '@bunker46/shared-types';
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import WebSocket from 'ws';

useWebSocketImplementation(WebSocket);

/** The only way the server connects to relays. */
export class RelayPool extends SimplePool {
  /**
   * nostr-tools reports EOSE by itself when a relay stays silent, by default after 4.4 seconds, which
   * is also within reach of a slow relay. Here it comes late enough to tell the two apart.
   */
  eoseFallbackMs = 60_000;

  /** SSRF prevention for every connection, whichever way its URL got here. */
  override allowConnectingToRelay = (url: string) => SafeRelayUrlSchema.safeParse(url).success;

  override async ensureRelay(...args: Parameters<SimplePool['ensureRelay']>) {
    const relay = await super.ensureRelay(...args);
    relay.baseEoseTimeout = this.eoseFallbackMs;
    return relay;
  }
}
