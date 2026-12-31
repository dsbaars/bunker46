<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { LANGUAGES, type Language } from '@bunker46/shared-types/language';
import { LANGUAGE_NAMES } from '@/i18n';

const { t } = useI18n();
const language = defineModel<Language>({ required: true });
</script>

<template>
  <select
    v-model="language"
    :aria-label="t('layout.language')"
    class="rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
  >
    <option v-for="lang in LANGUAGES" :key="lang" :value="lang" :lang="lang">
      {{ LANGUAGE_NAMES[lang] }}
    </option>
  </select>
</template>
