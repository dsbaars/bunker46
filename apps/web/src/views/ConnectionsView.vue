<script setup lang="ts">
import { ref, watch, onMounted, computed } from 'vue';
import { useActivityStream } from '@/composables/useActivityStream';
import { useRouter, useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Link2, KeyRound, Plug, Lock, Search } from '@lucide/vue';
import { DEFAULT_CONNECTION_PERMISSIONS, type PermissionDescriptor } from '@bunker46/shared-types';
import { api } from '@/lib/api';
import { permissionLabel, requestedPermissions } from '@/lib/permissions';
import { useUiStore } from '@/stores/ui';
import { useFormatting } from '@/composables/useFormatting';
import Button from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import Badge from '@/components/ui/Badge.vue';
import Input from '@/components/ui/Input.vue';
import PermissionPicker from '@/components/PermissionPicker.vue';
import PubkeyDisplay from '@/components/PubkeyDisplay.vue';
import { ApiError, errorText } from '@/lib/errors';
import { statusText } from '@/lib/status';

const { t } = useI18n();

const router = useRouter();
const route = useRoute();
const ui = useUiStore();
const { formatDateTime } = useFormatting();

const grantedCount = (c: Connection) => c.permissions.filter((p) => p.allowed).length;
const pendingCount = (c: Connection) => c.permissions.filter((p) => !p.allowed).length;

interface Connection {
  id: string;
  name: string;
  logoUrl?: string;
  status: string;
  clientPubkey: string;
  relays: string[];
  loggingEnabled: boolean;
  lastActivity?: string;
  createdAt: string;
  nsecKey: { publicKey: string; label: string };
  permissions: Array<{ method: string; kind?: number; allowed?: boolean }>;
  _count: { logs: number };
}

interface NsecKey {
  id: string;
  publicKey: string;
  label: string;
  createdAt: string;
}

const connections = ref<Connection[]>([]);
const nsecKeys = ref<NsecKey[]>([]);
const loading = ref(true);

const searchQuery = ref('');
type SortOption = 'lastUsed' | 'created' | 'name';
const sortBy = ref<SortOption>('lastUsed');

const filteredAndSortedConnections = computed(() => {
  const q = searchQuery.value.toLowerCase().trim();
  let list = connections.value;

  if (q) {
    list = list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.nsecKey.label.toLowerCase().includes(q) ||
        c.clientPubkey.toLowerCase().includes(q),
    );
  }

  return [...list].sort((a, b) => {
    if (sortBy.value === 'name') {
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    }
    if (sortBy.value === 'created') {
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    }
    // lastUsed: sort by lastActivity desc, nulls last, then createdAt desc
    const aTime = a.lastActivity ? new Date(a.lastActivity).getTime() : 0;
    const bTime = b.lastActivity ? new Date(b.lastActivity).getTime() : 0;
    if (bTime !== aTime) return bTime - aTime;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
});

const mode = ref<'idle' | 'generate' | 'import'>('idle');
const selectedKeyId = ref('');
const connectionName = ref('');
const generatedUri = ref('');
const generatedUriQr = ref('');
const generating = ref(false);
const copied = ref(false);
const error = ref('');

// The permissions the operator grants to the new connection. For a nostrconnect:// URI they start as
// the ones the app asks for, so the operator sees and confirms them before anything is granted.
const grantedPerms = ref<PermissionDescriptor[]>([...DEFAULT_CONNECTION_PERMISSIONS]);
const appRequestedPerms = ref<PermissionDescriptor[] | null>(null);
// Once the operator changes the selection, a change of the URI no longer replaces it: a permission
// they removed must not come back unnoticed.
const permsEdited = ref(false);

function editPerms(perms: PermissionDescriptor[]) {
  grantedPerms.value = perms;
  permsEdited.value = true;
}

const bunkerUri = ref('');
const uriPreviewImage = ref('');
const creating = ref(false);

async function loadConnectionsAndKeys() {
  try {
    const [conns, keys] = await Promise.all([
      api.get<Connection[]>('/connections'),
      api.get<NsecKey[]>('/connections/nsec-keys'),
    ]);
    connections.value = conns;
    nsecKeys.value = keys;
    if (ui.defaultKeyId && keys.some((k) => k.id === ui.defaultKeyId)) {
      selectedKeyId.value = ui.defaultKeyId;
    }
  } catch {
    // ignore
  } finally {
    loading.value = false;
  }
}

/** Check for ?import= or ?nostrconnect= (e.g. from extension redirect) and pre-fill the Use Nostrconnect URI form. */
function applyImportQuery() {
  const raw = (route.query.import as string) ?? (route.query.nostrconnect as string) ?? '';
  const uri = (typeof raw === 'string' ? raw : '').trim();
  if (!uri.startsWith('nostrconnect://')) return;
  bunkerUri.value = uri;
  enterMode('import');
  // Replace URL without the query so the param does not linger in the address bar
  router.replace({ path: route.path, query: {} });
}

onMounted(async () => {
  await loadConnectionsAndKeys();
  applyImportQuery();
});

useActivityStream(() => {
  loadConnectionsAndKeys();
});

// Parse nostrconnect:// URI reactively to extract name + image
watch(bunkerUri, (uri) => {
  uriPreviewImage.value = '';
  appRequestedPerms.value = requestedPermissions(uri.trim());
  if (!permsEdited.value) {
    grantedPerms.value = appRequestedPerms.value ?? [...DEFAULT_CONNECTION_PERMISSIONS];
  }
  if (!uri.trim().startsWith('nostrconnect://')) return;
  try {
    const withoutScheme = uri.replace(/^nostrconnect:\/\//, 'http://x/');
    const url = new URL(withoutScheme);
    const name = url.searchParams.get('name');
    const image = url.searchParams.get('image');
    if (name && !connectionName.value) connectionName.value = name;
    if (image) uriPreviewImage.value = image;
  } catch {
    // invalid URL, ignore
  }
});

// Also reset image preview when URI is cleared
watch(mode, () => {
  uriPreviewImage.value = '';
});

// Generate QR code for the bunker URI when it is set
watch(generatedUri, async (uri) => {
  if (!uri) {
    generatedUriQr.value = '';
    return;
  }
  try {
    const qrcode = await import('qrcode');
    generatedUriQr.value = await qrcode.toDataURL(uri, {
      width: 256,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    });
  } catch {
    generatedUriQr.value = '';
  }
});

function reset() {
  mode.value = 'idle';
  // keep selectedKeyId so the default key stays selected
  connectionName.value = '';
  generatedUri.value = '';
  generatedUriQr.value = '';
  generating.value = false;
  copied.value = false;
  error.value = '';
  bunkerUri.value = '';
  uriPreviewImage.value = '';
  creating.value = false;
  grantedPerms.value = [...DEFAULT_CONNECTION_PERMISSIONS];
  appRequestedPerms.value = null;
  permsEdited.value = false;
}

function enterMode(m: 'generate' | 'import') {
  mode.value = m;
  // pre-select default key when entering a mode
  if (
    !selectedKeyId.value &&
    ui.defaultKeyId &&
    nsecKeys.value.some((k) => k.id === ui.defaultKeyId)
  ) {
    selectedKeyId.value = ui.defaultKeyId;
  }
}

async function generateBunkerUri() {
  if (!selectedKeyId.value) return;
  generating.value = true;
  error.value = '';
  try {
    const res = await api.post<{ uri: string }>('/bunker/generate-bunker-uri', {
      nsecKeyId: selectedKeyId.value,
      name: connectionName.value || undefined,
      permissions: grantedPerms.value,
    });
    generatedUri.value = res.uri;
  } catch (err) {
    error.value = errorText(err, 'connections.errors.generate');
  } finally {
    generating.value = false;
  }
}

async function copyUri() {
  await navigator.clipboard.writeText(generatedUri.value);
  copied.value = true;
  setTimeout(() => (copied.value = false), 2000);
}

async function importConnection() {
  if (!bunkerUri.value.trim() || !selectedKeyId.value) return;
  creating.value = true;
  error.value = '';

  try {
    const parsed = await api.post<any>('/bunker/parse-uri', { uri: bunkerUri.value.trim() });
    if (parsed.type === 'invalid') {
      error.value = errorText(
        new ApiError(parsed.error ?? '', 400, parsed.code),
        'connections.errors.invalidUri',
      );
      return;
    }

    const clientPubkey =
      parsed.type === 'nostrconnect'
        ? parsed.clientPubkey || parsed.pubkey || ''
        : parsed.pubkey || '';

    await api.post('/connections', {
      nsecKeyId: selectedKeyId.value,
      clientPubkey,
      name: connectionName.value || parsed.name || t('connections.unnamed'),
      logoUrl: uriPreviewImage.value || parsed.image || undefined,
      relays: parsed.relays || [],
      secret: parsed.secret,
      remotePubkey: parsed.type === 'bunker' ? parsed.pubkey : undefined,
      permissions: grantedPerms.value,
      type: parsed.type,
    });

    connections.value = await api.get<Connection[]>('/connections');
    reset();
  } catch (err) {
    error.value = errorText(err, 'connections.errors.create');
  } finally {
    creating.value = false;
  }
}

async function refreshConnections() {
  connections.value = await api.get<Connection[]>('/connections');
}

function statusVariant(status: string) {
  switch (status) {
    case 'ACTIVE':
      return 'success' as const;
    case 'PENDING':
      return 'default' as const;
    case 'REVOKED':
      return 'destructive' as const;
    default:
      return 'secondary' as const;
  }
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center justify-between gap-3 mb-6">
      <h1 class="text-2xl font-bold">
        {{ t('connections.title') }}
      </h1>
      <div v-if="mode === 'idle'" class="flex flex-wrap gap-2">
        <Button @click="enterMode('generate')">
          <KeyRound class="w-4 h-4 mr-2 shrink-0" />
          {{ t('connections.generate') }}
        </Button>
        <Button variant="ghost" @click="enterMode('import')">
          <Link2 class="w-4 h-4 mr-2 shrink-0" />
          {{ t('connections.useNostrconnect') }}
        </Button>
      </div>
      <Button v-else variant="ghost" @click="reset">
        {{ t('common.cancel') }}
      </Button>
    </div>

    <!-- Generate bunker:// URI -->
    <Card v-if="mode === 'generate'" class="mb-6">
      <h2 class="text-lg font-semibold mb-2">
        {{ t('connections.generate') }}
      </h2>
      <p class="text-sm text-muted-foreground mb-4">
        {{ t('connections.generateHelp') }}
      </p>

      <div v-if="!generatedUri" class="space-y-4">
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('connections.nsecKey') }}</label>
          <select
            v-model="selectedKeyId"
            class="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="" disabled>
              {{ t('connections.selectKey') }}
            </option>
            <option v-for="key in nsecKeys" :key="key.id" :value="key.id">
              {{ key.label }}{{ ui.defaultKeyId === key.id ? ' ★' : '' }}
            </option>
          </select>
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{
            t('connections.nameOptional')
          }}</label>
          <Input v-model="connectionName" :placeholder="t('connections.nameOptionalPlaceholder')" />
        </div>

        <!-- Operator-chosen permissions, granted on connect (default-deny). -->
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('common.permissions') }}</label>
          <p class="text-xs text-muted-foreground mb-2">
            {{ t('connections.permissionsHelp') }}
          </p>

          <PermissionPicker v-model="grantedPerms" />
        </div>

        <p v-if="nsecKeys.length === 0" class="text-sm text-muted-foreground">
          <i18n-t keypath="connections.addKeyFirst" scope="global">
            <template #addKey>
              <router-link to="/keys" class="text-primary hover:underline">{{
                t('connections.addKey')
              }}</router-link>
            </template>
          </i18n-t>
        </p>
        <p v-if="error" class="text-sm text-destructive">
          {{ error }}
        </p>
        <Button :loading="generating" :disabled="!selectedKeyId" @click="generateBunkerUri">
          {{ t('connections.generateSubmit') }}
        </Button>
      </div>

      <div v-else class="space-y-4">
        <div class="p-4 rounded-lg bg-muted/50 border border-border">
          <p class="text-xs text-muted-foreground mb-2">
            {{ t('connections.copyHelp') }}
          </p>
          <div class="flex flex-col sm:flex-row items-start gap-4">
            <img
              v-if="generatedUriQr"
              :src="generatedUriQr"
              :alt="t('connections.qrAlt')"
              class="w-48 h-48 rounded border border-border bg-white shrink-0"
            />
            <div
              class="font-mono text-sm break-all select-all bg-background rounded p-3 border border-border min-w-0 flex-1"
            >
              {{ generatedUri }}
            </div>
          </div>
        </div>
        <div class="flex flex-wrap gap-3">
          <Button @click="copyUri">
            {{ t(copied ? 'connections.copied' : 'connections.copy') }}
          </Button>
          <Button variant="ghost" @click="generatedUri = ''">
            {{ t('connections.generateAnother') }}
          </Button>
        </div>
        <p class="text-xs text-muted-foreground">
          {{ t('connections.waiting') }}
          <button
            class="text-primary hover:underline ml-1 cursor-pointer"
            @click="refreshConnections"
          >
            {{ t('common.refresh') }}
          </button>
        </p>
      </div>
    </Card>

    <!-- Use Nostrconnect URI -->
    <Card v-if="mode === 'import'" class="mb-6">
      <h2 class="text-lg font-semibold mb-2">
        {{ t('connections.useNostrconnect') }}
      </h2>
      <p class="text-sm text-muted-foreground mb-4">
        <i18n-t keypath="connections.importHelp" scope="global">
          <template #scheme>
            <code class="text-primary">nostrconnect://</code>
          </template>
        </i18n-t>
      </p>
      <div class="space-y-4">
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{
            t('connections.nostrconnectUri')
          }}</label>
          <Input v-model="bunkerUri" placeholder="nostrconnect://..." class="font-mono text-sm" />
        </div>

        <!-- Image preview extracted from URI -->
        <div
          v-if="uriPreviewImage"
          class="flex items-center gap-3 p-3 rounded-lg bg-muted/50 border border-border"
        >
          <img
            :src="uriPreviewImage"
            :alt="t('connections.appIcon')"
            class="w-12 h-12 rounded-lg object-contain bg-white"
            @error="uriPreviewImage = ''"
          />
          <div>
            <p class="text-sm font-medium">
              {{ connectionName || t('connections.unknownApp') }}
            </p>
            <p class="text-xs text-muted-foreground">
              {{ t('connections.extracted') }}
            </p>
          </div>
        </div>

        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('connections.nsecKey') }}</label>
          <select
            v-model="selectedKeyId"
            class="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="" disabled>
              {{ t('connections.selectKey') }}
            </option>
            <option v-for="key in nsecKeys" :key="key.id" :value="key.id">
              {{ key.label }}{{ ui.defaultKeyId === key.id ? ' ★' : '' }}
            </option>
          </select>
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('connections.name') }}</label>
          <Input v-model="connectionName" :placeholder="t('connections.namePlaceholder')" />
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('common.permissions') }}</label>
          <p class="text-xs text-muted-foreground mb-2">
            <template v-if="permsEdited">
              {{ t('connections.permissionsEdited') }}
              <template v-if="appRequestedPerms?.length">
                {{
                  t('connections.appAsksFor', {
                    permissions: appRequestedPerms.map(permissionLabel).join(', '),
                  })
                }}
              </template>
            </template>
            <template v-else-if="appRequestedPerms">
              {{ t('connections.appAsksForThese') }}
            </template>
            <template v-else>
              {{ t('connections.appAsksForNone') }}
            </template>
            {{ t('connections.otherwiseDenied') }}
          </p>
          <PermissionPicker :model-value="grantedPerms" @update:model-value="editPerms" />
        </div>
        <p v-if="error" class="text-sm text-destructive">
          {{ error }}
        </p>
        <Button
          :loading="creating"
          :disabled="!bunkerUri.trim() || !selectedKeyId"
          @click="importConnection"
        >
          {{ t('connections.create') }}
        </Button>
      </div>
    </Card>

    <!-- Search and sort -->
    <div
      v-if="!loading && connections.length > 0 && mode === 'idle'"
      class="flex flex-col sm:flex-row gap-3 mb-4"
    >
      <div class="relative flex-1">
        <Search
          class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none"
        />
        <Input
          v-model="searchQuery"
          :placeholder="t('connections.searchPlaceholder')"
          class="pl-9"
        />
      </div>
      <select
        v-model="sortBy"
        class="rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring shrink-0"
      >
        <option value="lastUsed">
          {{ t('connections.sort.lastUsed') }}
        </option>
        <option value="created">
          {{ t('connections.sort.created') }}
        </option>
        <option value="name">
          {{ t('connections.sort.name') }}
        </option>
      </select>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="text-muted-foreground">
      {{ t('connections.loading') }}
    </div>

    <!-- Empty state -->
    <div v-else-if="connections.length === 0 && mode === 'idle'" class="text-center py-12">
      <div class="flex justify-center mb-4">
        <Plug class="w-12 h-12 text-muted-foreground" />
      </div>
      <p class="text-muted-foreground mb-2">
        {{ t('connections.empty') }}
      </p>
      <p class="text-sm text-muted-foreground mb-4">
        <i18n-t keypath="connections.emptyHelp" scope="global">
          <template #scheme>
            <code class="text-primary">bunker://</code>
          </template>
        </i18n-t>
      </p>
      <div class="flex flex-wrap gap-3 justify-center">
        <Button @click="enterMode('generate')">
          <KeyRound class="w-4 h-4 mr-2 shrink-0" />
          {{ t('connections.generate') }}
        </Button>
      </div>
    </div>

    <!-- No search results -->
    <div
      v-else-if="connections.length > 0 && filteredAndSortedConnections.length === 0"
      class="text-center py-12"
    >
      <p class="text-muted-foreground">
        {{ t('connections.noResults') }}
      </p>
    </div>

    <!-- Connection list -->
    <div
      v-else-if="filteredAndSortedConnections.length > 0"
      class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
    >
      <Card
        v-for="conn in filteredAndSortedConnections"
        :key="conn.id"
        class="cursor-pointer hover:border-primary/50 transition-colors"
        @click="router.push(`/connections/${conn.id}`)"
      >
        <div class="flex items-start gap-3">
          <div v-if="conn.logoUrl" class="w-10 h-10 rounded-lg bg-muted shrink-0 overflow-hidden">
            <img :src="conn.logoUrl" :alt="conn.name" class="w-full h-full object-cover" />
          </div>
          <div
            v-else
            class="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0"
          >
            <span class="text-primary font-bold">{{ conn.name.charAt(0).toUpperCase() }}</span>
          </div>

          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2">
              <h3 class="font-semibold truncate">
                {{ conn.name }}
              </h3>
              <Badge :variant="statusVariant(conn.status)">
                {{ statusText(conn.status) }}
              </Badge>
            </div>
            <p class="text-xs text-muted-foreground mt-1 flex items-center gap-1 truncate">
              <span class="truncate">{{ conn.nsecKey.label }} · </span>
              <span @click.stop
                ><PubkeyDisplay :pubkey="conn.clientPubkey" :truncate="true"
              /></span>
            </p>
            <div class="flex items-center gap-3 mt-2 text-xs text-muted-foreground flex-wrap">
              <span class="flex items-center gap-1">
                <Lock class="w-3.5 h-3.5 shrink-0" />
                {{ t('connections.granted', grantedCount(conn)) }}
              </span>
              <span
                v-if="pendingCount(conn) > 0"
                class="flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium"
              >
                {{ t('connections.pending', pendingCount(conn)) }}
              </span>
              <span>{{ t('connections.logs', conn._count.logs) }}</span>
              <span v-if="conn.lastActivity">
                {{ t('connections.last', { date: formatDateTime(conn.lastActivity) }) }}
              </span>
            </div>
          </div>
        </div>
      </Card>
    </div>
  </div>
</template>
