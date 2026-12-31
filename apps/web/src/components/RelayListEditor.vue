<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RelayStatusDto } from '@bunker46/shared-types';
import { useFormatting } from '@/composables/useFormatting';
import { useRelayStatus } from '@/composables/useRelayStatus';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';

const { t } = useI18n();

const relays = defineModel<string[]>({ required: true });
const props = defineProps<{
  /** Relays to mark as default. */
  defaults?: string[];
  /** Key to test relays with; the server picks one when omitted. */
  nsecKeyId?: string;
}>();

const { statuses, testing, test } = useRelayStatus();
const { formatDateTime } = useFormatting();
const newRelay = ref('');
const error = ref('');

function addRelay() {
  const url = newRelay.value.trim();
  if (!url) return;
  if (!url.startsWith('wss://') && !url.startsWith('ws://')) {
    error.value = t('relays.errors.scheme');
    return;
  }
  if (relays.value.includes(url)) {
    error.value = t('relays.errors.duplicate');
    return;
  }
  error.value = '';
  relays.value = [...relays.value, url];
  newRelay.value = '';
  void test(url, props.nsecKeyId);
}

function removeRelay(url: string) {
  relays.value = relays.value.filter((r) => r !== url);
}

function statusLabel(status?: RelayStatusDto) {
  if (status?.online == null) return t('relays.notChecked');
  if (!status.online) return t('relays.offline');
  return t(status.requiresAuth ? 'relays.onlineLogin' : 'relays.online');
}

function statusVariant(status?: RelayStatusDto) {
  if (status?.online == null) return 'secondary' as const;
  return status.online ? ('success' as const) : ('destructive' as const);
}
</script>

<template>
  <div>
    <div v-if="relays.length > 0" class="space-y-2 mb-4">
      <div
        v-for="relay in relays"
        :key="relay"
        class="py-2 px-3 rounded-lg bg-muted/30 border border-border/50"
        data-testid="relay-row"
      >
        <div class="flex items-center justify-between flex-wrap gap-x-3 gap-y-1">
          <span class="text-sm font-mono break-all">{{ relay }}</span>
          <div class="flex flex-wrap items-center gap-2">
            <Badge v-if="defaults?.includes(relay)" variant="secondary" class="text-xs">
              {{ t('relays.default') }}
            </Badge>
            <Badge :variant="statusVariant(statuses[relay])" class="text-xs">
              {{ testing[relay] ? t('relays.testing') : statusLabel(statuses[relay]) }}
            </Badge>
            <button
              type="button"
              class="text-xs text-primary hover:underline cursor-pointer disabled:opacity-40"
              :disabled="testing[relay]"
              @click="test(relay, nsecKeyId)"
            >
              {{ t('relays.test') }}
            </button>
            <button
              type="button"
              class="text-xs text-destructive hover:underline cursor-pointer"
              @click="removeRelay(relay)"
            >
              {{ t('common.remove') }}
            </button>
          </div>
        </div>
        <p
          v-if="statuses[relay]?.lastCheck || statuses[relay]?.error"
          class="text-xs text-muted-foreground mt-1"
        >
          <template v-if="statuses[relay]?.lastCheck">
            {{
              t('relays.lastSeen', {
                date: statuses[relay]?.lastOnline
                  ? formatDateTime(statuses[relay]!.lastOnline!)
                  : t('relays.never'),
                checked: formatDateTime(statuses[relay]!.lastCheck!),
              })
            }}
          </template>
          <span v-if="statuses[relay]?.error" class="block text-destructive break-words">
            {{ statuses[relay]?.error }}
          </span>
        </p>
      </div>
    </div>

    <div class="flex gap-3 mb-4">
      <Input
        v-model="newRelay"
        placeholder="wss://relay.example.com"
        class="flex-1 font-mono text-sm"
        @keyup.enter="addRelay"
      />
      <Button :disabled="!newRelay.trim()" @click="addRelay">
        {{ t('common.add') }}
      </Button>
    </div>

    <p v-if="error" class="text-sm text-destructive mb-4">
      {{ error }}
    </p>
  </div>
</template>
