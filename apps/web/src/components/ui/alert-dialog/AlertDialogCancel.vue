<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { AlertDialogCancel } from 'reka-ui';

const { t } = useI18n();
</script>

<template>
  <AlertDialogCancel as-child>
    <button
      class="inline-flex items-center justify-center rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 border border-input bg-background hover:bg-accent hover:text-accent-foreground h-9 px-4 py-2 cursor-pointer"
    >
      <slot>{{ t('common.cancel') }}</slot>
    </button>
  </AlertDialogCancel>
</template>
