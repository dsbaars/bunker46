<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api } from '@/lib/api';
import { permissionId, permissionLabel } from '@/lib/permissions';
import { useFormatting } from '@/composables/useFormatting';
import Button from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import Badge from '@/components/ui/Badge.vue';
import PubkeyDisplay from '@/components/PubkeyDisplay.vue';
import RelayListEditor from '@/components/RelayListEditor.vue';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { errorText } from '@/lib/errors';
import { statusText } from '@/lib/status';

const { t } = useI18n();

const route = useRoute();
const router = useRouter();
const connection = ref<any>(null);
const logs = ref<any[]>([]);
const loading = ref(true);
const logsLoading = ref(false);

// Methods the signer gates behind explicit permission (default-deny). The others
// (connect, ping, get_public_key, switch_relays, logout) are always available.
const GATED_METHODS = [
  'sign_event',
  'nip04_encrypt',
  'nip04_decrypt',
  'nip44_encrypt',
  'nip44_decrypt',
];

type Perm = { method: string; kind?: number | null; allowed?: boolean };

onMounted(async () => {
  try {
    const [conn, logsRes] = await Promise.all([
      api.get(`/connections/${route.params.id}`),
      api.get<any>(`/connections/${route.params.id}/logs?limit=50`).catch(() => ({ data: [] })),
    ]);
    connection.value = conn;
    relays.value = [...connection.value.relays];
    logs.value = logsRes.data || [];
  } catch {
    router.push('/connections');
  } finally {
    loading.value = false;
  }
});

const grantedPerms = computed<Perm[]>(() =>
  ((connection.value?.permissions ?? []) as Perm[]).filter((p) => p.allowed),
);
const pendingPerms = computed<Perm[]>(() =>
  ((connection.value?.permissions ?? []) as Perm[]).filter((p) => !p.allowed),
);

// A method-level grant (no kind) authorizes every kind for that method. The toggle reflects ONLY this
// all-kinds state — a connection that has just kind-scoped grants (e.g. sign_event:1) shows the toggle
// OFF, so the control never overstates what is allowed. The specific kinds appear as chips above.
function isMethodAllKinds(method: string) {
  return grantedPerms.value.some((p) => p.method === method && p.kind == null);
}

const wirePerm = (p: Perm) => ({ method: p.method, ...(p.kind != null ? { kind: p.kind } : {}) });

async function reloadConnection() {
  connection.value = await api.get(`/connections/${route.params.id}`);
}

const permissionsSaving = ref(false);

// One change at a time, until the result is on screen: the next change is based on the permissions
// shown, so an overlapping one would undo this one, and the server could handle them in either order.
async function changePermissions(change: () => Promise<unknown>) {
  if (permissionsSaving.value) return;
  permissionsSaving.value = true;
  try {
    await change();
    await reloadConnection();
  } finally {
    permissionsSaving.value = false;
  }
}

// Replace the GRANTED whitelist; the backend preserves any pending requests.
async function setGranted(perms: Perm[]) {
  await changePermissions(() =>
    api.put(`/connections/${route.params.id}/permissions`, {
      permissions: perms.map(wirePerm),
    }),
  );
}

// Grant a method for ALL kinds: replace any kind-scoped grants for this method with a single
// method-level (kindless) grant, which the signer treats as "any kind".
async function grantAllKinds(method: string) {
  await setGranted([...grantedPerms.value.filter((p) => p.method !== method), { method }]);
}

// Remove every grant for this method (both the all-kinds row and any kind-scoped rows).
async function revokeMethod(method: string) {
  await setGranted(grantedPerms.value.filter((p) => p.method !== method));
}

const newKind = ref('');

// Grant a single specific event kind (e.g. sign_event:30078) typed by the operator. No-op on an
// invalid number or a kind that is already granted (either specifically or via an all-kinds grant).
async function grantKind(method: string, kindStr: string) {
  if (permissionsSaving.value) return;
  const kind = Number.parseInt(kindStr, 10);
  if (!Number.isInteger(kind) || kind < 0) return;
  const alreadyGranted = grantedPerms.value.some(
    (p) => p.method === method && (p.kind == null || p.kind === kind),
  );
  if (alreadyGranted) {
    newKind.value = '';
    return;
  }
  await setGranted([...grantedPerms.value, { method, kind }]);
  newKind.value = '';
}

async function revokePerm(perm: Perm) {
  await setGranted(grantedPerms.value.filter((p) => permissionId(p) !== permissionId(perm)));
}

async function grantAll() {
  await setGranted(GATED_METHODS.map((m) => ({ method: m })));
}

async function revokeAll() {
  await setGranted([]);
}

async function approvePerm(perm: Perm) {
  await changePermissions(() =>
    api.post(`/connections/${route.params.id}/permissions/approve`, {
      permissions: [wirePerm(perm)],
    }),
  );
}

async function denyPerm(perm: Perm) {
  await changePermissions(() =>
    api.post(`/connections/${route.params.id}/permissions/deny`, {
      permissions: [wirePerm(perm)],
    }),
  );
}

// Send the requests that are on screen: the app may have added others since they were loaded.
async function approveAllPending() {
  await changePermissions(() =>
    api.post(`/connections/${route.params.id}/permissions/approve`, {
      permissions: pendingPerms.value.map(wirePerm),
    }),
  );
}

async function denyAllPending() {
  await changePermissions(() => api.post(`/connections/${route.params.id}/permissions/deny`, {}));
}

const relays = ref<string[]>([]);
const relaysSaving = ref(false);
const relaysSaved = ref(false);
const relaysError = ref('');
const relaysChanged = computed(
  () => JSON.stringify(relays.value) !== JSON.stringify(connection.value?.relays),
);

async function saveRelays() {
  relaysSaving.value = true;
  relaysError.value = '';
  try {
    const res = await api.put<{ relays: string[] }>(`/connections/${route.params.id}/relays`, {
      relays: relays.value,
    });
    connection.value.relays = res.relays;
    relays.value = [...res.relays];
    relaysSaved.value = true;
    setTimeout(() => (relaysSaved.value = false), 2000);
  } catch (err) {
    relaysError.value = errorText(err, 'errors.saveFailed');
  } finally {
    relaysSaving.value = false;
  }
}

async function toggleLogging() {
  if (!connection.value) return;
  const newVal = !connection.value.loggingEnabled;
  await api.patch(`/connections/${route.params.id}/logging`, { enabled: newVal });
  connection.value.loggingEnabled = newVal;
}

async function revokeConnection() {
  if (!connection.value) return;
  await api.patch(`/connections/${route.params.id}/status`, { status: 'REVOKED' });
  connection.value.status = 'REVOKED';
}

async function reactivateConnection() {
  if (!connection.value) return;
  await api.patch(`/connections/${route.params.id}/status`, { status: 'ACTIVE' });
  connection.value.status = 'ACTIVE';
}

const deleteConfirmOpen = ref(false);
const deleting = ref(false);

function promptDeleteConnection() {
  deleteConfirmOpen.value = true;
}

async function confirmDeleteConnection() {
  deleting.value = true;
  try {
    await api.delete(`/connections/${route.params.id}`);
    router.push('/connections');
  } finally {
    deleting.value = false;
    deleteConfirmOpen.value = false;
  }
}

async function refreshLogs() {
  logsLoading.value = true;
  try {
    const res = await api.get<any>(`/connections/${route.params.id}/logs?limit=50`);
    logs.value = res.data || [];
  } catch {
    /* ignore */
  } finally {
    logsLoading.value = false;
  }
}

const methodCounts = computed(() => {
  const counts: Record<string, number> = {};
  for (const log of logs.value) {
    const key = log.eventKind != null ? `${log.method}:${log.eventKind}` : log.method;
    counts[key] = (counts[key] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]);
});

function statusVariant(status: string) {
  switch (status) {
    case 'ACTIVE':
      return 'success' as const;
    case 'REVOKED':
      return 'destructive' as const;
    default:
      return 'secondary' as const;
  }
}

function resultVariant(result: string) {
  switch (result) {
    case 'APPROVED':
      return 'success' as const;
    case 'ERROR':
      return 'destructive' as const;
    case 'DENIED':
      return 'destructive' as const;
    default:
      return 'secondary' as const;
  }
}

const { formatDateTime } = useFormatting();
function formatTime(ts: string) {
  return formatDateTime(ts);
}
</script>

<template>
  <div v-if="loading" class="text-muted-foreground">
    {{ t('common.loading') }}
  </div>

  <div v-else-if="connection">
    <div class="flex items-center gap-3 mb-6">
      <button
        class="text-muted-foreground hover:text-foreground cursor-pointer"
        @click="router.push('/connections')"
      >
        {{ t('connectionDetail.back') }}
      </button>
    </div>

    <div class="flex flex-col sm:flex-row items-start gap-4 mb-8">
      <div v-if="connection.logoUrl" class="w-16 h-16 rounded-xl bg-muted overflow-hidden shrink-0">
        <img :src="connection.logoUrl" :alt="connection.name" class="w-full h-full object-cover" />
      </div>
      <div
        v-else
        class="w-16 h-16 rounded-xl bg-primary/10 flex items-center justify-center shrink-0"
      >
        <span class="text-primary font-bold text-2xl">{{
          connection.name.charAt(0).toUpperCase()
        }}</span>
      </div>

      <div class="flex-1">
        <div class="flex items-center gap-3 flex-wrap">
          <h1 class="text-2xl font-bold">
            {{ connection.name }}
          </h1>
          <Badge :variant="statusVariant(connection.status)">
            {{ statusText(connection.status) }}
          </Badge>
        </div>
        <p class="text-sm text-muted-foreground mt-1">
          <i18n-t keypath="connectionDetail.client" scope="global">
            <template #pubkey>
              <PubkeyDisplay :pubkey="connection.clientPubkey" />
            </template>
          </i18n-t>
        </p>
        <p class="text-sm text-muted-foreground">
          {{ t('connectionDetail.key', { label: connection.nsecKey?.label }) }}
          <template v-if="connection.nsecKey?.publicKey">
            (<PubkeyDisplay :pubkey="connection.nsecKey.publicKey" :truncate="true" />)
          </template>
        </p>
        <p v-if="connection.lastActivity" class="text-xs text-muted-foreground mt-1">
          {{ t('connectionDetail.lastActivity', { date: formatTime(connection.lastActivity) }) }}
        </p>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <!-- Permissions -->
      <Card>
        <div class="flex flex-wrap gap-x-3 gap-y-1 items-center justify-between mb-4">
          <h2 class="text-lg font-semibold">
            {{ t('common.permissions') }}
          </h2>
          <div class="flex flex-wrap gap-x-2">
            <button
              class="text-xs text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              :disabled="permissionsSaving"
              @click="grantAll"
            >
              {{ t('connectionDetail.grantAll') }}
            </button>
            <button
              v-if="grantedPerms.length"
              class="text-xs text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              :disabled="permissionsSaving"
              @click="revokeAll"
            >
              {{ t('connectionDetail.revokeAll') }}
            </button>
          </div>
        </div>

        <!-- Pending requests awaiting operator approval -->
        <div
          v-if="pendingPerms.length"
          class="mb-4 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30"
        >
          <div class="flex flex-wrap gap-x-3 gap-y-1 items-center justify-between mb-2">
            <p class="text-sm font-medium text-amber-600 dark:text-amber-400">
              {{ t('connectionDetail.pendingRequests', pendingPerms.length) }}
            </p>
            <div class="flex flex-wrap gap-x-2">
              <button
                class="text-xs text-primary hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                :disabled="permissionsSaving"
                @click="approveAllPending"
              >
                {{ t('connectionDetail.approveAll') }}
              </button>
              <button
                class="text-xs text-destructive hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                :disabled="permissionsSaving"
                @click="denyAllPending"
              >
                {{ t('connectionDetail.denyAll') }}
              </button>
            </div>
          </div>
          <div class="space-y-1">
            <div
              v-for="perm in pendingPerms"
              :key="permissionId(perm)"
              class="flex flex-wrap gap-x-3 gap-y-1 items-center justify-between py-1"
            >
              <span class="text-sm font-mono">{{ permissionLabel(perm) }}</span>
              <div class="flex gap-1">
                <button
                  class="text-xs px-2 py-1 rounded bg-primary/10 text-primary hover:bg-primary/20 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  :disabled="permissionsSaving"
                  @click="approvePerm(perm)"
                >
                  {{ t('connectionDetail.approve') }}
                </button>
                <button
                  class="text-xs px-2 py-1 rounded bg-destructive/10 text-destructive hover:bg-destructive/20 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  :disabled="permissionsSaving"
                  @click="denyPerm(perm)"
                >
                  {{ t('connectionDetail.deny') }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="mb-4 p-3 rounded-lg bg-blue-500/10 border border-blue-500/30">
          <p class="text-sm font-medium text-blue-600 dark:text-blue-400">
            {{ t('connectionDetail.defaultDeny') }}
          </p>
          <p class="text-xs text-muted-foreground mt-1">
            <i18n-t keypath="connectionDetail.defaultDenyHelp" scope="global">
              <template #connect>
                <span class="font-mono">connect</span>
              </template>
              <template #ping>
                <span class="font-mono">ping</span>
              </template>
              <template #getPublicKey>
                <span class="font-mono">get_public_key</span>
              </template>
              <template #switchRelays>
                <span class="font-mono">switch_relays</span>
              </template>
              <template #logout>
                <span class="font-mono">logout</span>
              </template>
            </i18n-t>
          </p>
        </div>

        <!-- Granted permissions -->
        <div v-if="grantedPerms.length" class="mb-4">
          <p class="text-xs text-muted-foreground mb-2">
            {{ t('connectionDetail.granted') }}
          </p>
          <div class="flex flex-wrap gap-2">
            <span
              v-for="perm in grantedPerms"
              :key="permissionId(perm)"
              class="inline-flex items-center gap-1 text-xs font-mono px-2 py-1 rounded bg-primary/10 text-primary"
            >
              {{ permissionLabel(perm) }}
              <button
                class="hover:text-destructive cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                :title="t('common.revoke')"
                :disabled="permissionsSaving"
                @click="revokePerm(perm)"
              >
                ×
              </button>
            </span>
          </div>
        </div>
        <p v-else class="mb-4 text-sm text-muted-foreground">
          {{ t('connectionDetail.noneGranted') }}
        </p>

        <!-- Quick toggle for the gated capability methods. The toggle grants the method for ALL kinds
             (method-level); per-kind grants for sign_event are added via the input below. -->
        <div class="space-y-1">
          <p class="text-xs text-muted-foreground mb-1">
            {{ t('permissions.allowAllKinds') }}
          </p>
          <div
            v-for="method in GATED_METHODS"
            :key="method"
            class="flex items-center justify-between py-2 border-b border-border/50 last:border-0"
          >
            <span class="text-sm font-mono">{{ method }}</span>
            <button
              :class="[
                'w-12 h-6 rounded-full transition-colors cursor-pointer relative',
                'disabled:opacity-40 disabled:cursor-not-allowed',
                isMethodAllKinds(method) ? 'bg-primary' : 'bg-muted',
              ]"
              :title="
                t(
                  isMethodAllKinds(method)
                    ? 'connectionDetail.revokeAllKinds'
                    : 'permissions.allowAllKinds',
                )
              "
              :disabled="permissionsSaving"
              @click="isMethodAllKinds(method) ? revokeMethod(method) : grantAllKinds(method)"
            >
              <span
                :class="[
                  'absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform',
                  isMethodAllKinds(method) ? 'left-6' : 'left-0.5',
                ]"
              />
            </button>
          </div>
        </div>

        <!-- Grant a single specific sign_event kind (e.g. 30078 for app data) without allowing all kinds. -->
        <div class="mt-4 pt-3 border-t border-border/50">
          <p class="text-xs text-muted-foreground mb-2">
            {{ t('connectionDetail.allowSpecificKind') }}
          </p>
          <div class="flex items-center gap-2">
            <input
              v-model="newKind"
              type="number"
              min="0"
              inputmode="numeric"
              :placeholder="t('connectionDetail.kindPlaceholder')"
              class="flex-1 min-w-0 h-9 rounded-md border border-border bg-background px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              @keyup.enter="grantKind('sign_event', newKind)"
            />
            <button
              class="h-9 px-3 whitespace-nowrap rounded-md bg-primary/10 text-primary text-sm hover:bg-primary/20 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              :disabled="!newKind || permissionsSaving"
              @click="grantKind('sign_event', newKind)"
            >
              {{ t('common.addKind') }}
            </button>
          </div>
        </div>
      </Card>

      <div class="space-y-6">
        <!-- Activity summary -->
        <Card>
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-semibold">
              {{ t('connectionDetail.recentActivity') }}
            </h2>
            <button
              class="text-xs text-primary hover:underline cursor-pointer"
              @click="refreshLogs"
            >
              {{ t(logsLoading ? 'common.loading' : 'common.refresh') }}
            </button>
          </div>

          <div v-if="logs.length === 0" class="text-sm text-muted-foreground">
            {{ t('connectionDetail.noActivity') }}
          </div>

          <div v-else>
            <div v-if="methodCounts.length > 0" class="mb-4">
              <p class="text-xs text-muted-foreground mb-2">
                {{ t('connectionDetail.methodsUsed', logs.length) }}
              </p>
              <div class="flex flex-wrap gap-2">
                <Badge v-for="[method, count] in methodCounts" :key="method" variant="secondary">
                  {{ method }} × {{ count }}
                </Badge>
              </div>
            </div>

            <div class="max-h-64 overflow-y-auto space-y-1">
              <div
                v-for="log in logs.slice(0, 20)"
                :key="log.id"
                class="flex items-center justify-between text-xs py-1.5 border-b border-border/30 last:border-0"
              >
                <div class="flex items-center gap-2">
                  <Badge :variant="resultVariant(log.result)" class="text-[10px]">
                    {{ statusText(log.result) }}
                  </Badge>
                  <span class="font-mono">
                    {{ log.method }}{{ log.eventKind != null ? `:${log.eventKind}` : '' }}
                  </span>
                </div>
                <span class="text-muted-foreground">
                  {{ formatTime(log.createdAt) }}
                </span>
              </div>
            </div>

            <router-link
              v-if="logs.length > 20"
              :to="`/connections/${connection.id}/logs`"
              class="block text-sm text-primary hover:underline mt-3"
            >
              {{ t('connectionDetail.viewAllLogs', { count: logs.length }) }}
            </router-link>
          </div>
        </Card>

        <!-- Relays -->
        <Card>
          <h2 class="text-lg font-semibold mb-2">
            {{ t('connectionDetail.relays') }}
          </h2>
          <p class="text-sm text-muted-foreground mb-4">
            <i18n-t keypath="connectionDetail.relaysHelp" scope="global">
              <template #ownRelays>
                <router-link to="/settings/relays" class="text-primary hover:underline">{{
                  t('connectionDetail.ownRelays')
                }}</router-link>
              </template>
            </i18n-t>
          </p>
          <p v-if="relays.length === 0" class="text-sm text-muted-foreground mb-4">
            {{ t('connectionDetail.onlyOwnRelays') }}
          </p>
          <RelayListEditor v-model="relays" :nsec-key-id="connection.nsecKeyId" />
          <p v-if="relaysError" class="text-sm text-destructive mb-4">
            {{ relaysError }}
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <Button :loading="relaysSaving" :disabled="!relaysChanged" @click="saveRelays">
              {{ t(relaysSaved ? 'common.saved' : 'connectionDetail.saveRelays') }}
            </Button>
            <Button v-if="relays.length > 0" variant="ghost" @click="relays = []">
              {{ t('connectionDetail.useOwnRelays') }}
            </Button>
          </div>
        </Card>

        <!-- Options -->
        <Card>
          <h2 class="text-lg font-semibold mb-4">
            {{ t('connectionDetail.options') }}
          </h2>
          <div class="space-y-4">
            <div class="flex items-center justify-between">
              <div>
                <div class="font-medium text-sm">
                  {{ t('connectionDetail.detailedLogging') }}
                </div>
                <div class="text-xs text-muted-foreground">
                  {{ t('connectionDetail.detailedLoggingHelp') }}
                </div>
              </div>
              <button
                :class="[
                  'w-12 h-6 rounded-full transition-colors cursor-pointer relative',
                  connection.loggingEnabled ? 'bg-primary' : 'bg-muted',
                ]"
                @click="toggleLogging"
              >
                <span
                  :class="[
                    'absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform',
                    connection.loggingEnabled ? 'left-6' : 'left-0.5',
                  ]"
                />
              </button>
            </div>
          </div>
        </Card>

        <!-- Danger -->
        <Card>
          <h2 class="text-lg font-semibold mb-4">
            {{ t('connectionDetail.dangerZone') }}
          </h2>
          <div class="space-y-3">
            <Button
              v-if="connection.status === 'ACTIVE'"
              variant="outline"
              class="w-full"
              @click="revokeConnection"
            >
              {{ t('connectionDetail.revokeConnection') }}
            </Button>
            <Button
              v-if="connection.status === 'REVOKED'"
              variant="outline"
              class="w-full"
              @click="reactivateConnection"
            >
              {{ t('connectionDetail.reactivateConnection') }}
            </Button>
            <Button variant="destructive" class="w-full" @click="promptDeleteConnection">
              {{ t('connectionDetail.deleteConnection') }}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  </div>

  <!-- Delete connection confirmation dialog -->
  <AlertDialog v-model:open="deleteConfirmOpen">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('connectionDetail.deleteTitle') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ t('connectionDetail.deleteHelp') }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('common.cancel') }}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" @click.prevent="confirmDeleteConnection">
          {{ t(deleting ? 'common.deleting' : 'common.delete') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
