import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h } from 'vue';
import { $auth } from '@/stores/auth';
import { useActivityStream } from './useActivityStream';

const fetchMock = vi.fn();
const onActivity = vi.fn();

/** An answer of which the test decides what comes in and when it ends. */
function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  return {
    response: { ok: true, status: 200, body },
    send: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
    end: () => controller.close(),
  };
}

function mount() {
  const app = createApp(
    defineComponent({
      setup() {
        useActivityStream(onActivity);
        return () => h('div');
      },
    }),
  );
  app.mount(document.createElement('div'));
  return app;
}

describe('useActivityStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    onActivity.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    $auth.set({ accessToken: 'token', user: null, requiresTotp: false });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  it('connects again after an interruption, and refreshes for what was missed', async () => {
    const [first, second] = [stream(), stream()];
    fetchMock.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    const app = mount();
    first.send('data: connected\n\n: heartbeat\n\ndata: act');
    await tick();
    expect(onActivity).not.toHaveBeenCalled();
    first.send('ivity\n\n');
    await tick();
    expect(onActivity).toHaveBeenCalledTimes(1);

    first.end();
    await tick(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    second.send('data: connected\n\n');
    await tick();
    expect(onActivity).toHaveBeenCalledTimes(2);
    app.unmount();
  });

  it('waits longer after each failure, and stops when the page is left', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    const app = mount();
    await tick(5_000 + 10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await tick(19_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    app.unmount();
    await tick(600_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('renews an expired token first', async () => {
    const json = async () => ({ accessToken: 'new' });
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({ ok: true, status: 200, json })
      .mockResolvedValueOnce(stream().response);
    const app = mount();
    await tick(5_000);
    expect(fetchMock.mock.calls[2]).toEqual([
      '/api/events/stream',
      expect.objectContaining({ headers: { Authorization: 'Bearer new' } }),
    ]);
    app.unmount();
  });

  it('does not try again on a server without Redis', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    const app = mount();
    await tick(600_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    app.unmount();
  });
});
