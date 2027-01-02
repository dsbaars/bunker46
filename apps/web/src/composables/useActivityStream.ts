import { onMounted, onUnmounted } from 'vue';
import { useAuthStore } from '@/stores/auth';

const RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;

/** Read the stream until it ends, and call `onData` for each message. */
async function readMessages(body: ReadableStream<Uint8Array>, onData: (data: string) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('data: ')) onData(line.slice(6).trim());
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Subscribe to server-sent activity events (e.g. connection used, new connection).
 * When Redis is configured, the server pushes an event so the UI can refetch.
 * Calls onActivity when an event is received, and after an interruption, for what was missed.
 * Uses fetch + ReadableStream so the token is sent via Authorization header (not in URL).
 */
export function useActivityStream(onActivity: () => void) {
  const auth = useAuthStore();
  const abortController = new AbortController();
  const { signal } = abortController;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = RETRY_MS;
  let interrupted = false;

  function retryLater() {
    interrupted = true;
    retryTimer = setTimeout(() => void connect(), retryDelay);
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
  }

  async function connect(): Promise<void> {
    const token = auth.accessToken;
    if (!token) return;
    try {
      const res = await fetch('/api/events/stream', {
        signal,
        headers: { Authorization: `Bearer ${token}` },
      });
      // The server has no Redis, so there is nothing to wait for.
      if (res.status === 503) return;
      if (res.status === 401) await auth.renew();
      if (res.ok && res.body) {
        await readMessages(res.body, (data) => {
          if (data === 'connected') {
            retryDelay = RETRY_MS;
            if (interrupted) onActivity();
            interrupted = false;
          }
          if (data === 'activity') onActivity();
        });
      }
    } catch {
      // Left the page, or a network error.
    }
    if (!signal.aborted) retryLater();
  }

  onMounted(() => void connect());

  onUnmounted(() => {
    clearTimeout(retryTimer);
    abortController.abort();
  });
}
