import { finalizeEvent } from 'nostr-tools/pure';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeKey, TestRelay } from '../../test/test-relay.js';
import { RelayPool } from './relay-pool.js';

describe('RelayPool', () => {
  let relay: TestRelay;
  const pool = new RelayPool();
  const connected = vi.fn();

  beforeEach(async () => {
    relay = await TestRelay.start(false);
    connected.mockReset();
    relay.server.on('connection', connected);
  });
  afterEach(async () => {
    pool.destroy();
    await relay.close();
  });

  it('never connects to a private address, to publish or to subscribe', async () => {
    const mapped = relay.url.replace('ws://127.0.0.1', 'wss://[::ffff:127.0.0.1]');
    const event = finalizeEvent(
      { kind: 24133, created_at: 0, tags: [], content: '' },
      makeKey().sk,
    );
    for (const url of [relay.url, mapped]) {
      await expect(pool.publish([url], event)[0]).rejects.toMatch(/skipped/);
      const reason = await new Promise((resolve) =>
        pool.subscribe([url], { kinds: [1] }, { onclose: ([closed]) => resolve(closed?.reason) }),
      );
      expect(reason).toMatch(/skipped/);
    }
    expect(connected).not.toHaveBeenCalled();
  });
});
