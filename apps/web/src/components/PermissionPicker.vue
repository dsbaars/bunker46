<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PermissionDescriptor } from '@bunker46/shared-types';
import { GATED_METHODS, permissionId, permissionLabel } from '@/lib/permissions';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';

const { t } = useI18n();

type Method = PermissionDescriptor['method'];

/** The permissions the operator grants. An empty list grants nothing. */
const permissions = defineModel<PermissionDescriptor[]>({ required: true });
const newKind = ref('');

const isAllKinds = (method: Method) =>
  permissions.value.some((p) => p.method === method && p.kind == null);

function toggleMethod(method: Method) {
  // Toggle a method-level (all-kinds) grant. Granting all kinds replaces any kind-scoped rows for it.
  const others = permissions.value.filter((p) => p.method !== method);
  permissions.value = isAllKinds(method) ? others : [...others, { method }];
}

function remove(perm: PermissionDescriptor) {
  permissions.value = permissions.value.filter((p) => permissionId(p) !== permissionId(perm));
}

// Grant every gated method for all kinds, or clear the whole selection.
const allMethodsAllKinds = computed(() => GATED_METHODS.every((m) => isAllKinds(m)));
function toggleAll() {
  permissions.value = allMethodsAllKinds.value ? [] : GATED_METHODS.map((method) => ({ method }));
}

function addKind() {
  const kind = Number.parseInt(newKind.value, 10);
  if (!Number.isInteger(kind) || kind < 0) return;
  const exists = permissions.value.some(
    (p) => p.method === 'sign_event' && (p.kind == null || p.kind === kind),
  );
  if (!exists) permissions.value = [...permissions.value, { method: 'sign_event', kind }];
  newKind.value = '';
}
</script>

<template>
  <div v-if="permissions.length" class="flex flex-wrap gap-2 mb-3">
    <span
      v-for="perm in permissions"
      :key="permissionId(perm)"
      data-testid="picked-permission"
      class="inline-flex items-center gap-1 text-xs font-mono px-2 py-1 rounded bg-primary/10 text-primary"
    >
      {{ permissionLabel(perm) }}
      <button
        type="button"
        class="hover:text-destructive cursor-pointer"
        :title="t('common.remove')"
        @click="remove(perm)"
      >
        ×
      </button>
    </span>
  </div>
  <p v-else class="text-xs text-muted-foreground mb-3">
    {{ t('permissions.none') }}
  </p>

  <div class="rounded-lg border border-border divide-y divide-border/50">
    <!-- Master toggle: grant every gated method (all kinds) at once, or clear all. -->
    <div class="flex items-center justify-between px-3 py-2 bg-muted/30">
      <span class="text-sm font-medium">{{ t('permissions.all') }}</span>
      <button
        type="button"
        :class="[
          'w-12 h-6 rounded-full transition-colors cursor-pointer relative',
          allMethodsAllKinds ? 'bg-primary' : 'bg-muted',
        ]"
        :title="allMethodsAllKinds ? t('permissions.clearAll') : t('permissions.grantAll')"
        @click="toggleAll"
      >
        <span
          :class="[
            'absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform',
            allMethodsAllKinds ? 'left-6' : 'left-0.5',
          ]"
        />
      </button>
    </div>
    <div
      v-for="method in GATED_METHODS"
      :key="method"
      class="flex items-center justify-between px-3 py-2"
    >
      <span class="text-sm font-mono">
        {{ method }}
        <span v-if="method === 'sign_event'" class="text-xs text-muted-foreground ml-1">{{
          t('permissions.allKinds')
        }}</span>
      </span>
      <button
        type="button"
        :class="[
          'w-12 h-6 rounded-full transition-colors cursor-pointer relative',
          isAllKinds(method) ? 'bg-primary' : 'bg-muted',
        ]"
        :title="
          isAllKinds(method) ? t('permissions.removeAllKinds') : t('permissions.allowAllKinds')
        "
        @click="toggleMethod(method)"
      >
        <span
          :class="[
            'absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform',
            isAllKinds(method) ? 'left-6' : 'left-0.5',
          ]"
        />
      </button>
    </div>
  </div>

  <div class="flex items-center gap-2 mt-3">
    <Input
      v-model="newKind"
      type="number"
      min="0"
      :placeholder="t('permissions.kindPlaceholder')"
      class="flex-1 font-mono text-sm"
      @keyup.enter="addKind"
    />
    <Button variant="ghost" :disabled="!newKind" @click="addKind">
      {{ t('common.addKind') }}
    </Button>
  </div>
</template>
