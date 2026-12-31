import { onMounted, onUnmounted, ref } from 'vue';
import type { RelayStatusDto } from '@bunker46/shared-types';
import { api } from '@/lib/api';
import { errorText } from '@/lib/errors';

/** The server checks its relays every 30 seconds. */
const REFRESH_MS = 30_000;

type TestResult = Pick<RelayStatusDto, 'url' | 'online' | 'requiresAuth' | 'error'>;

/** Relay statuses as seen by the server, by relay URL. */
export function useRelayStatus() {
  const statuses = ref<Record<string, RelayStatusDto>>({});
  const testing = ref<Record<string, boolean>>({});
  let timer: ReturnType<typeof setInterval> | undefined;

  async function refresh() {
    try {
      const list = await api.get<RelayStatusDto[]>('/bunker/relays/status');
      for (const status of list) {
        // Keep a newer result of the test button.
        const shown = statuses.value[status.url]?.lastCheck;
        if (!shown || (status.lastCheck && status.lastCheck > shown)) {
          statuses.value[status.url] = status;
        }
      }
    } catch {
      // Keep showing the last known statuses.
    }
  }

  async function test(url: string, nsecKeyId?: string) {
    testing.value[url] = true;
    const known = statuses.value[url];
    let result: TestResult;
    try {
      result = await api.post<TestResult>('/bunker/relays/test', { url, nsecKeyId });
    } catch (err) {
      const error = errorText(err, 'relays.errors.test');
      result = { url, online: null, requiresAuth: known?.requiresAuth ?? false, error };
    } finally {
      testing.value[url] = false;
    }
    const now = new Date().toISOString();
    statuses.value[url] = {
      ...result,
      url,
      lastCheck: result.online === null ? (known?.lastCheck ?? null) : now,
      lastOnline: result.online ? now : (known?.lastOnline ?? null),
    };
  }

  onMounted(() => {
    void refresh();
    timer = setInterval(refresh, REFRESH_MS);
  });
  onUnmounted(() => clearInterval(timer));

  return { statuses, testing, refresh, test };
}
