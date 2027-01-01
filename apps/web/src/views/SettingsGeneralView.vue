<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '@/lib/api';
import { useSettingsStore } from '@/stores/settings';
import { formatDate as fmtDate, formatTime as fmtTime } from '@/lib/formatting';
import type { Language, UserSettingsDto } from '@bunker46/shared-types';
import Card from '@/components/ui/Card.vue';
import Button from '@/components/ui/Button.vue';
import { errorText } from '@/lib/errors';
import { useUiStore } from '@/stores/ui';
import { language as currentLanguage, localeFor } from '@/i18n';
import AboutCard from '@/components/AboutCard.vue';
import LanguageSelect from '@/components/LanguageSelect.vue';

const { t } = useI18n();

const settingsStore = useSettingsStore();
const ui = useUiStore();

const language = ref<Language>(currentLanguage.value);
const dateFormat = ref('locale');
const timeFormat = ref('12h');
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const success = ref('');

const EXAMPLE = '2026-02-19T15:45:00';
const withExample = (label: string, example: string) =>
  `${label}  ${t('settings.example', { example })}`;

const dateFormats = computed(() =>
  ['locale', 'MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'].map((value) => ({
    value,
    label: withExample(
      value === 'locale' ? t('settings.dateFormatLocale') : value,
      fmtDate(EXAMPLE, value, localeFor(language.value)),
    ),
  })),
);

const timeFormats = computed(() => [
  { value: '12h', label: withExample(t('settings.time12h'), '3:45 PM') },
  { value: '24h', label: withExample(t('settings.time24h'), '15:45') },
]);

onMounted(async () => {
  loading.value = true;
  try {
    const settings = await api.get<UserSettingsDto>('/users/me/settings');
    if (settings.language) language.value = settings.language;
    dateFormat.value = settings.dateFormat;
    timeFormat.value = settings.timeFormat;
  } catch {
    // use defaults
  } finally {
    loading.value = false;
  }
});

async function save() {
  error.value = '';
  success.value = '';
  saving.value = true;
  try {
    await api.patch('/users/me/settings', {
      language: language.value,
      dateFormat: dateFormat.value,
      timeFormat: timeFormat.value,
    });
    settingsStore.set({ dateFormat: dateFormat.value, timeFormat: timeFormat.value });
    await ui.setLanguage(language.value);
    success.value = t('settings.saved');
  } catch (err) {
    error.value = errorText(err, 'settings.errors.save');
  } finally {
    saving.value = false;
  }
}

function previewDate(): string {
  return fmtDate(new Date().toISOString(), dateFormat.value, localeFor(language.value));
}

function previewTime(): string {
  return fmtTime(new Date().toISOString(), timeFormat.value);
}
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-6">
      {{ t('settings.title') }}
    </h1>

    <div v-if="loading" class="text-sm text-muted-foreground">
      {{ t('settings.loading') }}
    </div>

    <div v-else class="space-y-6 max-w-lg">
      <Card>
        <h2 class="text-lg font-semibold mb-1">
          {{ t('settings.language') }}
        </h2>
        <p class="text-sm text-muted-foreground mb-5">
          {{ t('settings.languageHelp') }}
        </p>
        <LanguageSelect v-model="language" class="w-full" />
      </Card>

      <Card>
        <h2 class="text-lg font-semibold mb-1">
          {{ t('settings.dateTime') }}
        </h2>
        <p class="text-sm text-muted-foreground mb-5">
          {{ t('settings.dateTimeHelp') }}
        </p>

        <div class="space-y-5">
          <!-- Date format -->
          <div>
            <label class="text-sm font-medium mb-2 block">{{ t('settings.dateFormat') }}</label>
            <div class="space-y-2">
              <label
                v-for="opt in dateFormats"
                :key="opt.value"
                class="flex items-center gap-3 p-3 rounded-lg border border-border cursor-pointer transition-colors"
                :class="
                  dateFormat === opt.value ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                "
              >
                <input
                  v-model="dateFormat"
                  type="radio"
                  :value="opt.value"
                  class="accent-primary"
                />
                <span class="text-sm font-mono">{{ opt.label }}</span>
              </label>
            </div>
          </div>

          <!-- Time format -->
          <div>
            <label class="text-sm font-medium mb-2 block">{{ t('settings.timeFormat') }}</label>
            <div class="space-y-2">
              <label
                v-for="opt in timeFormats"
                :key="opt.value"
                class="flex items-center gap-3 p-3 rounded-lg border border-border cursor-pointer transition-colors"
                :class="
                  timeFormat === opt.value ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                "
              >
                <input
                  v-model="timeFormat"
                  type="radio"
                  :value="opt.value"
                  class="accent-primary"
                />
                <span class="text-sm font-mono">{{ opt.label }}</span>
              </label>
            </div>
          </div>

          <!-- Preview -->
          <div class="rounded-lg bg-muted/50 p-4">
            <p class="text-xs text-muted-foreground mb-1">
              {{ t('settings.preview') }}
            </p>
            <p class="text-sm font-mono">{{ previewDate() }} · {{ previewTime() }}</p>
          </div>

          <div class="flex items-center gap-3">
            <Button :loading="saving" @click="save">
              {{ t('settings.save') }}
            </Button>
            <p v-if="success" class="text-sm text-green-600 dark:text-green-400">
              {{ success }}
            </p>
            <p v-if="error" class="text-sm text-destructive">
              {{ error }}
            </p>
          </div>
        </div>
      </Card>

      <AboutCard />
    </div>
  </div>
</template>
