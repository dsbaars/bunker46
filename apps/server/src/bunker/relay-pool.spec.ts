import { lookup } from 'node:dns';
import { once } from 'node:events';
import { createServer, type AddressInfo, type LookupFunction } from 'node:net';
import { finalizeEvent } from 'nostr-tools/pure';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeKey, TestRelay } from '../../test/test-relay.js';
import { publicLookup, RelayPool } from './relay-pool.js';

vi.mock('node:dns', () => ({ lookup: vi.fn() }));

const resolveTo = (...addresses: string[]) =>
  vi.mocked(lookup).mockImplementation(((
    _host: string,
    _options: object,
    done: (...args: unknown[]) => void,
  ) =>
    done(
      null,
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    )) as never);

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

  it('never connects to a host name that points to a private address', async () => {
    resolveTo('::ffff:127.0.0.1', '127.0.0.1');
    // Counts TCP connections: one is already too many, whatever happens to the TLS handshake.
    const server = createServer((socket) => (connected(), socket.destroy())).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `wss://relay.example.com:${(server.address() as AddressInfo).port}`;

    const reason = await new Promise((resolve) =>
      pool.subscribe([url], { kinds: [1] }, { onclose: ([closed]) => resolve(closed?.reason) }),
    );
    expect(reason).toMatch(/connection failed/);
    expect(lookup).toHaveBeenCalledWith('relay.example.com', expect.anything(), expect.anything());
    expect(connected).not.toHaveBeenCalled();
    server.close();
  });
});

describe('publicLookup', () => {
  const run = (options: Parameters<LookupFunction>[1]) =>
    new Promise((resolve) =>
      publicLookup('relay.example.com', options, (err, ...result) => resolve(err ?? result)),
    );

  it('returns only the public addresses, in the form asked for', async () => {
    resolveTo('10.0.0.1', '2606:4700::1', '8.8.8.8');
    expect(await run({ all: true })).toEqual([
      [
        { address: '2606:4700::1', family: 6 },
        { address: '8.8.8.8', family: 4 },
      ],
    ]);
    expect(await run({})).toEqual(['2606:4700::1', 6]);
  });

  it('fails when only private addresses are left, or when the lookup itself fails', async () => {
    resolveTo('10.0.0.1');
    expect(await run({ all: true })).toMatchObject({
      message: expect.stringContaining('private address'),
    });
    vi.mocked(lookup).mockImplementation(((
      _h: string,
      _o: object,
      done: (...args: unknown[]) => void,
    ) => done(new Error('ENOTFOUND'))) as never);
    expect(await run({ all: true })).toMatchObject({ message: 'ENOTFOUND' });
  });
});
