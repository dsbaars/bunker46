<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useStore } from '@nanostores/vue';
import { Key, Star, Trash2, Pencil, RefreshCw } from '@lucide/vue';
import { api } from '@/lib/api';
import { useUiStore, $ui } from '@/stores/ui';
import { useFormatting } from '@/composables/useFormatting';
import { deriveNip06Key, generateMnemonic } from '@/lib/nip06';
import Button from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import Badge from '@/components/ui/Badge.vue';
import Input from '@/components/ui/Input.vue';
import PubkeyDisplay from '@/components/PubkeyDisplay.vue';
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
import { errorText, LocalizedError } from '@/lib/errors';

const { t } = useI18n();

interface NsecKey {
  id: string;
  publicKey: string;
  label: string;
  createdAt: string;
}

const keys = ref<NsecKey[]>([]);
const loading = ref(true);

type AddMode = 'none' | 'import' | 'mnemonic';
const addMode = ref<AddMode>('none');

// --- Import nsec form ---
const nsecInput = ref('');
const labelInput = ref('');
const addError = ref('');
const adding = ref(false);

// --- NIP-06 mnemonic form ---
const mnemonicInput = ref('');
const mnemonicAccountStr = ref('0');
const mnemonicLabel = ref('');
const mnemonicError = ref('');
const mnemonicDeriving = ref(false);
const mnemonicGenerating = ref(false);

// --- Rename ---
const renamingKeyId = ref<string | null>(null);
const renameLabel = ref('');
const renameError = ref('');
const renaming = ref(false);

// --- Delete confirmation ---
const deleteConfirmOpen = ref(false);
const deleteTargetId = ref<string | null>(null);
const deleteError = ref('');
const deleteErrorOpen = ref(false);
const deleting = ref(false);

const ui = useUiStore();
const uiState = useStore($ui);
const { formatDate } = useFormatting();

onMounted(async () => {
  await loadKeys();
});

async function loadKeys() {
  loading.value = true;
  try {
    keys.value = await api.get<NsecKey[]>('/connections/nsec-keys');
  } catch {
    // ignore
  } finally {
    loading.value = false;
  }
}

function openAddMode(mode: AddMode) {
  addMode.value = mode;
  nsecInput.value = '';
  labelInput.value = '';
  addError.value = '';
  mnemonicInput.value = '';
  mnemonicAccountStr.value = '0';
  mnemonicLabel.value = '';
  mnemonicError.value = '';
}

function closeAddMode() {
  addMode.value = 'none';
}

async function addKey() {
  addError.value = '';
  adding.value = true;
  try {
    const raw = nsecInput.value.trim();
    let nsecHex: string;
    let publicKey: string;

    const toHex = (bytes: Uint8Array) =>
      Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const fromHex = (hex: string) =>
      new Uint8Array(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));

    if (raw.startsWith('nsec1')) {
      const { nip19 } = await import('nostr-tools');
      const { getPublicKey } = await import('nostr-tools/pure');
      let decoded: ReturnType<typeof nip19.decode>;
      try {
        decoded = nip19.decode(raw);
      } catch {
        throw new LocalizedError('keys.errors.invalidNsec');
      }
      if (decoded.type !== 'nsec') throw new LocalizedError('keys.errors.invalidNsec');
      nsecHex = toHex(decoded.data);
      publicKey = getPublicKey(decoded.data);
    } else if (/^[0-9a-f]{64}$/i.test(raw)) {
      nsecHex = raw.toLowerCase();
      const { getPublicKey } = await import('nostr-tools/pure');
      publicKey = getPublicKey(fromHex(raw));
    } else {
      throw new LocalizedError('keys.errors.nsecFormat');
    }

    await api.post('/connections/nsec-keys', {
      nsecHex,
      publicKey,
      label: labelInput.value.trim() || t('keys.defaultLabel'),
    });

    closeAddMode();
    await loadKeys();
  } catch (err) {
    addError.value = errorText(err, 'keys.errors.add');
  } finally {
    adding.value = false;
  }
}

function handleGenerateMnemonic() {
  mnemonicGenerating.value = true;
  try {
    mnemonicInput.value = generateMnemonic();
    mnemonicError.value = '';
  } catch (err) {
    mnemonicError.value = errorText(err, 'keys.errors.generateMnemonic');
  } finally {
    mnemonicGenerating.value = false;
  }
}

async function addKeyFromMnemonic() {
  mnemonicError.value = '';
  mnemonicDeriving.value = true;
  try {
    const account = Math.max(0, parseInt(mnemonicAccountStr.value, 10) || 0);
    const { nsecHex, publicKey } = await deriveNip06Key(mnemonicInput.value, account);
    await api.post('/connections/nsec-keys', {
      nsecHex,
      publicKey,
      label: mnemonicLabel.value.trim() || t('keys.defaultMnemonicLabel'),
    });
    closeAddMode();
    await loadKeys();
  } catch (err) {
    mnemonicError.value = errorText(err, 'keys.errors.derive');
  } finally {
    mnemonicDeriving.value = false;
  }
}

function startRename(key: NsecKey) {
  renamingKeyId.value = key.id;
  renameLabel.value = key.label;
  renameError.value = '';
}

function cancelRename() {
  renamingKeyId.value = null;
  renameLabel.value = '';
  renameError.value = '';
}

async function saveRename(id: string) {
  const label = renameLabel.value.trim();
  if (!label) {
    renameError.value = t('keys.errors.emptyLabel');
    return;
  }
  renaming.value = true;
  renameError.value = '';
  try {
    await api.patch(`/connections/nsec-keys/${id}`, { label });
    renamingKeyId.value = null;
    await loadKeys();
  } catch (err) {
    renameError.value = errorText(err, 'keys.errors.rename');
  } finally {
    renaming.value = false;
  }
}

function promptDeleteKey(id: string) {
  deleteTargetId.value = id;
  deleteConfirmOpen.value = true;
}

async function confirmDeleteKey() {
  if (!deleteTargetId.value) return;
  deleting.value = true;
  deleteError.value = '';
  const id = deleteTargetId.value;
  try {
    await api.delete(`/connections/nsec-keys/${id}`);
    if (ui.defaultKeyId === id) ui.setDefaultKey(null);
    deleteConfirmOpen.value = false;
    deleteTargetId.value = null;
    await loadKeys();
  } catch (err) {
    deleteError.value = errorText(err, 'keys.errors.delete');
    deleteConfirmOpen.value = false;
    deleteErrorOpen.value = true;
  } finally {
    deleting.value = false;
  }
}

function setDefault(id: string) {
  ui.setDefaultKey(ui.defaultKeyId === id ? null : id);
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-center justify-between gap-3 mb-6">
      <h1 class="text-2xl font-bold">
        {{ t('keys.title') }}
      </h1>
      <div v-if="addMode === 'none'" class="flex flex-wrap gap-2">
        <Button @click="openAddMode('import')">
          {{ t('keys.import') }}
        </Button>
        <Button variant="outline" @click="openAddMode('mnemonic')">
          {{ t('keys.fromMnemonic') }}
        </Button>
      </div>
      <Button v-else variant="ghost" @click="closeAddMode">
        {{ t('common.cancel') }}
      </Button>
    </div>

    <!-- Import nsec form -->
    <Card v-if="addMode === 'import'" class="mb-6">
      <h2 class="text-lg font-semibold mb-2">
        {{ t('keys.importTitle') }}
      </h2>
      <p class="text-sm text-muted-foreground mb-4">
        <i18n-t keypath="keys.importHelp" scope="global">
          <template #nsec>
            <code class="text-primary">nsec1...</code>
          </template>
        </i18n-t>
      </p>
      <div class="space-y-3">
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('keys.nsec') }}</label>
          <Input
            v-model="nsecInput"
            type="password"
            :placeholder="t('keys.nsecPlaceholder')"
            class="font-mono"
          />
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('keys.label') }}</label>
          <Input v-model="labelInput" :placeholder="t('keys.labelPlaceholder')" />
        </div>
        <p v-if="addError" class="text-sm text-destructive">
          {{ addError }}
        </p>
        <Button :loading="adding" @click="addKey">
          {{ t('keys.import') }}
        </Button>
      </div>
    </Card>

    <!-- NIP-06 mnemonic form -->
    <Card v-if="addMode === 'mnemonic'" class="mb-6">
      <h2 class="text-lg font-semibold mb-2">
        {{ t('keys.mnemonicTitle') }}
      </h2>
      <p class="text-sm text-muted-foreground mb-4">
        <i18n-t keypath="keys.mnemonicHelp" scope="global">
          <template #nip>
            <a
              href="https://nips.nostr.com/6"
              target="_blank"
              rel="noopener noreferrer"
              class="text-primary hover:underline"
              >NIP-06</a
            >
          </template>
          <template #path>
            <code class="text-primary">m/44'/1237'/&lt;account&gt;'/0/0</code>
          </template>
        </i18n-t>
      </p>
      <div class="space-y-3">
        <div>
          <div class="flex items-center justify-between mb-1.5">
            <label class="text-sm font-medium">{{ t('keys.mnemonic') }}</label>
            <button
              class="text-xs text-primary hover:underline flex items-center gap-1 cursor-pointer"
              type="button"
              @click="handleGenerateMnemonic"
            >
              <RefreshCw class="w-3 h-3" />
              {{ t('keys.generateMnemonic') }}
            </button>
          </div>
          <textarea
            v-model="mnemonicInput"
            rows="3"
            :placeholder="t('keys.mnemonicPlaceholder')"
            class="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring resize-none"
          />
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('keys.account') }}</label>
          <Input v-model="mnemonicAccountStr" type="number" min="0" placeholder="0" class="w-24" />
          <p class="text-xs text-muted-foreground mt-1">
            {{ t('keys.accountHelp') }}
          </p>
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('keys.label') }}</label>
          <Input v-model="mnemonicLabel" :placeholder="t('keys.labelPlaceholder')" />
        </div>
        <p v-if="mnemonicError" class="text-sm text-destructive">
          {{ mnemonicError }}
        </p>
        <Button
          :loading="mnemonicDeriving"
          :disabled="!mnemonicInput.trim()"
          @click="addKeyFromMnemonic"
        >
          {{ t('keys.derive') }}
        </Button>
      </div>
    </Card>

    <div v-if="loading" class="text-muted-foreground">
      {{ t('keys.loading') }}
    </div>

    <div v-else-if="keys.length === 0" class="text-center py-12">
      <div class="flex justify-center mb-4">
        <Key class="w-12 h-12 text-muted-foreground" />
      </div>
      <p class="text-muted-foreground mb-4">
        {{ t('keys.empty') }}
      </p>
      <div class="flex gap-2 justify-center">
        <Button @click="openAddMode('import')">
          {{ t('keys.emptyImport') }}
        </Button>
        <Button variant="outline" @click="openAddMode('mnemonic')">
          {{ t('keys.emptyFromMnemonic') }}
        </Button>
      </div>
    </div>

    <div v-else class="space-y-3">
      <p class="text-xs text-muted-foreground mb-1">
        {{ t('keys.starHelp') }}
      </p>
      <Card
        v-for="key in keys"
        :key="key.id"
        :class="uiState.defaultKeyId === key.id ? 'border-primary/50' : ''"
      >
        <div class="flex items-center justify-between gap-4">
          <div class="flex-1 min-w-0">
            <!-- Rename mode -->
            <div v-if="renamingKeyId === key.id" class="flex items-center gap-2 mb-1">
              <Input
                v-model="renameLabel"
                class="h-7 text-sm py-0"
                @keydown.enter="saveRename(key.id)"
                @keydown.esc="cancelRename"
              />
              <Button size="sm" :loading="renaming" @click="saveRename(key.id)">
                {{ t('common.save') }}
              </Button>
              <Button size="sm" variant="ghost" @click="cancelRename">
                {{ t('common.cancel') }}
              </Button>
            </div>
            <div v-else class="flex items-center gap-2 mb-1">
              <h3 class="font-semibold">
                {{ key.label }}
              </h3>
              <Badge v-if="uiState.defaultKeyId === key.id" variant="default">
                {{ t('keys.default') }}
              </Badge>
            </div>
            <p v-if="renamingKeyId === key.id && renameError" class="text-xs text-destructive mb-1">
              {{ renameError }}
            </p>
            <p class="text-xs text-muted-foreground truncate">
              <PubkeyDisplay :pubkey="key.publicKey" />
            </p>
            <p class="text-xs text-muted-foreground mt-1">
              {{ t('keys.added', { date: formatDate(key.createdAt) }) }}
            </p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              :title="t(uiState.defaultKeyId === key.id ? 'keys.unsetDefault' : 'keys.setDefault')"
              class="p-1 rounded transition-colors cursor-pointer"
              :class="
                uiState.defaultKeyId === key.id
                  ? 'text-yellow-500'
                  : 'text-muted-foreground hover:text-yellow-500'
              "
              @click="setDefault(key.id)"
            >
              <Star :class="['w-5 h-5', uiState.defaultKeyId === key.id ? 'fill-current' : '']" />
            </button>
            <Button
              v-if="renamingKeyId !== key.id"
              variant="ghost"
              size="sm"
              @click="startRename(key)"
            >
              <Pencil class="w-4 h-4 mr-1.5 shrink-0" />
              {{ t('keys.rename') }}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="text-destructive hover:text-destructive"
              @click="promptDeleteKey(key.id)"
            >
              <Trash2 class="w-4 h-4 mr-1.5 shrink-0" />
              {{ t('common.delete') }}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  </div>

  <!-- Delete confirmation dialog -->
  <AlertDialog v-model:open="deleteConfirmOpen">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('keys.deleteTitle') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ t('keys.deleteHelp') }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('common.cancel') }}</AlertDialogCancel>
        <AlertDialogAction variant="destructive" @click.prevent="confirmDeleteKey">
          {{ t(deleting ? 'common.deleting' : 'common.delete') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <!-- Delete error dialog -->
  <AlertDialog v-model:open="deleteErrorOpen">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('keys.deleteFailedTitle') }}</AlertDialogTitle>
        <AlertDialogDescription>{{ deleteError }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogAction @click="deleteErrorOpen = false">
          {{ t('common.ok') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
