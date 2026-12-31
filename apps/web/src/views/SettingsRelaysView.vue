<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/lib/api';
import Button from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import RelayListEditor from '@/components/RelayListEditor.vue';
import { errorText } from '@/lib/errors';

const { t } = useI18n();

interface RelayInfo {
  id: string;
  url: string;
}

const relays = ref<string[]>([]);
const defaults = ref<string[]>([]);
const loading = ref(true);
const saving = ref(false);
const saved = ref(false);
const error = ref('');
const shareConnections = ref(true);
const sharingSaving = ref(false);
const sharingSaved = ref(false);
const sharingError = ref('');

onMounted(async () => {
  try {
    const res = await api.get<{
      relays: RelayInfo[];
      defaults: string[];
      shareRelayConnections: boolean;
    }>('/bunker/relays');
    relays.value = res.relays.map((r) => r.url);
    defaults.value = res.defaults;
    shareConnections.value = res.shareRelayConnections;
    if (relays.value.length === 0) {
      relays.value = [...res.defaults];
    }
  } catch {
    // ignore
  } finally {
    loading.value = false;
  }
});

function resetToDefaults() {
  relays.value = [...defaults.value];
}

async function saveSharing() {
  sharingSaving.value = true;
  sharingSaved.value = false;
  sharingError.value = '';
  try {
    await api.patch('/bunker/relays/sharing', { enabled: shareConnections.value });
    sharingSaved.value = true;
    setTimeout(() => (sharingSaved.value = false), 2000);
  } catch (err) {
    shareConnections.value = !shareConnections.value;
    sharingError.value = errorText(err, 'errors.saveFailed');
  } finally {
    sharingSaving.value = false;
  }
}

async function saveRelays() {
  saving.value = true;
  error.value = '';
  try {
    await api.post('/bunker/relays', { relays: relays.value });
    saved.value = true;
    setTimeout(() => (saved.value = false), 2000);
  } catch (err) {
    error.value = errorText(err, 'errors.saveFailed');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-6">
      {{ t('relays.title') }}
    </h1>

    <div v-if="loading" class="text-muted-foreground">
      {{ t('common.loading') }}
    </div>

    <div v-else class="space-y-6 max-w-2xl">
      <Card>
        <h2 class="text-lg font-semibold mb-2">
          {{ t('relays.active') }}
        </h2>
        <p class="text-sm text-muted-foreground mb-4">
          <i18n-t keypath="relays.activeHelp" scope="global">
            <template #scheme>
              <code class="text-primary">bunker://</code>
            </template>
          </i18n-t>
        </p>

        <div
          v-if="relays.length === 0"
          class="text-sm text-muted-foreground mb-4 p-3 rounded-lg bg-muted/50"
        >
          {{ t('relays.empty') }}
        </div>

        <RelayListEditor v-model="relays" :defaults="defaults" />

        <p v-if="error" class="text-sm text-destructive mb-4">
          {{ error }}
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <Button :loading="saving" @click="saveRelays">
            {{ t(saved ? 'common.saved' : 'relays.save') }}
          </Button>
          <Button variant="ghost" @click="resetToDefaults">
            {{ t('relays.reset') }}
          </Button>
        </div>
      </Card>

      <Card>
        <h2 class="text-lg font-semibold mb-2">
          {{ t('relays.connections') }}
        </h2>
        <label class="flex items-start gap-3 cursor-pointer">
          <input
            v-model="shareConnections"
            type="checkbox"
            class="accent-primary mt-1"
            :disabled="sharingSaving"
            @change="saveSharing"
          />
          <span>
            <span class="text-sm font-medium">{{ t('relays.share') }}</span>
            <span class="block text-sm text-muted-foreground mt-1">
              {{ t('relays.shareHelp') }}
            </span>
          </span>
        </label>
        <p v-if="sharingSaved" class="text-sm text-green-600 dark:text-green-400 mt-3">
          {{ t('common.saved') }}
        </p>
        <p v-if="sharingError" class="text-sm text-destructive mt-3">
          {{ sharingError }}
        </p>
      </Card>

      <Card>
        <h2 class="text-lg font-semibold mb-2">
          {{ t('relays.defaults') }}
        </h2>
        <p class="text-sm text-muted-foreground mb-3">
          {{ t('relays.defaultsHelp') }}
        </p>
        <div class="space-y-1">
          <div
            v-for="relay in defaults"
            :key="relay"
            class="text-sm font-mono text-muted-foreground"
          >
            {{ relay }}
          </div>
        </div>
      </Card>
    </div>
  </div>
</template>
