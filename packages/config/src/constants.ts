export const NOSTR_CONSTANTS = {
  NIP46_KIND: 24133,
  DEFAULT_RELAYS: [
    'wss://relay.nsec.app',
    'wss://relay.damus.io',
    'wss://nos.lol',
  ] as readonly string[],
  /**
   * How often (ms) the bunker watchdog checks relay connection status and
   * re-subscribes any listener whose relay(s) have dropped. Guards against
   * nostr-tools' built-in reconnect failing to recover from abrupt socket
   * errors (it gives up when an `error` fires before a clean `close`).
   */
  RELAY_WATCHDOG_INTERVAL_MS: 30_000,
  /**
   * A request is only handled when its date is at most this far (s) from the signer's clock. A relay
   * may keep requests and deliver them again after a restart, when the signer no longer knows that it
   * has handled them. Wide enough for clients whose clock is a few minutes off.
   */
  REQUEST_MAX_AGE_S: 600,
} as const;
