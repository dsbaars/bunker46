<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Activity,
  BarChart3,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Link2,
  PenLine,
} from '@lucide/vue';
import { useStore } from '@nanostores/vue';
import { api } from '@/lib/api';
import { useFormatting } from '@/composables/useFormatting';
import { useActivityStream } from '@/composables/useActivityStream';
import { toDateString } from '@/lib/formatting';
import { $settings } from '@/stores/settings';
import { DASHBOARD_PRESETS } from '@bunker46/shared-types';
import type {
  ActivityLogEntry,
  CustomRange,
  DashboardRange,
  DashboardStatsDto,
  PaginatedResponse,
} from '@bunker46/shared-types';
import StatCard from '@/components/ui/StatCard.vue';
import Card from '@/components/ui/Card.vue';
import Badge from '@/components/ui/Badge.vue';
import Button from '@/components/ui/Button.vue';
import DateRangePicker from '@/components/ui/DateRangePicker.vue';
import ActivityLineChart from '@/components/charts/ActivityLineChart.vue';
import MethodBarChart from '@/components/charts/MethodBarChart.vue';
import KindDoughnutChart from '@/components/charts/KindDoughnutChart.vue';
import { statusText } from '@/lib/status';
import { locale } from '@/i18n';

const { t } = useI18n();

const stats = ref<DashboardStatsDto | null>(null);
const loading = ref(true);
const { formatDate, formatDateTime } = useFormatting();
const settings = useStore($settings);

// --- Period, for the charts and the activity feed ---
const range = ref<DashboardRange>('7d');
const customRange = ref<CustomRange | null>(null);
const chartLoading = ref(false);
const chartError = ref(false);

const today = ref(toDateString(new Date()));
const oldestDate = computed(() => {
  const oldest = stats.value?.oldestActionAt;
  return oldest ? toDateString(new Date(oldest)) : today.value;
});

/** Without a time, a date string would be midnight UTC, which can be the day before. */
const formatDay = (date: string) => formatDate(`${date}T00:00:00`);

const customDescription = computed(() => {
  if (!customRange.value) return '';
  const { from, to } = customRange.value;
  return from === to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`;
});
const periodDescription = computed(() =>
  range.value === 'custom'
    ? customDescription.value
    : t(`dashboard.presetDescriptions.${range.value}`),
);

function periodParams() {
  const params = new URLSearchParams({
    range: range.value,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  if (range.value === 'custom' && customRange.value) {
    params.set('from', customRange.value.from);
    params.set('to', customRange.value.to);
  }
  return params;
}

// --- Activity feed state ---
const activityData = ref<ActivityLogEntry[]>([]);
const activityPage = ref(1);
const activityTotalPages = ref(1);
const activityTotal = ref(0);
const activityLoading = ref(false);
const filterConnection = ref('');
const filterMethod = ref('');

// Responses can arrive out of order when the period changes quickly. Only the last one counts.
let statsRequest = 0;
let activityRequest = 0;

async function loadStats() {
  const request = ++statsRequest;
  today.value = toDateString(new Date());
  try {
    const params = periodParams();
    params.set('locale', locale.value);
    const result = await api.get<DashboardStatsDto>(`/dashboard/stats?${params}`);
    if (request !== statsRequest) return;
    stats.value = result;
    chartError.value = false;
  } catch {
    if (request !== statsRequest) return;
    // After a change of period the charts would show the wrong one. A failed refresh can wait.
    if (chartLoading.value) chartError.value = true;
  }
  loading.value = false;
  chartLoading.value = false;
}

async function loadActivity() {
  const request = ++activityRequest;
  activityLoading.value = true;
  try {
    const params = periodParams();
    params.set('page', String(activityPage.value));
    params.set('limit', '15');
    if (filterConnection.value) params.set('connection', filterConnection.value);
    if (filterMethod.value) params.set('method', filterMethod.value);
    const res = await api.get<PaginatedResponse<ActivityLogEntry>>(`/dashboard/activity?${params}`);
    if (request !== activityRequest) return;
    activityData.value = res.data;
    activityTotalPages.value = res.totalPages;
    activityTotal.value = res.total;
  } catch {
    if (request !== activityRequest) return;
    activityData.value = [];
    activityTotalPages.value = 1;
    activityTotal.value = 0;
  }
  activityLoading.value = false;
}

function selectRange(next: DashboardRange) {
  range.value = next;
  activityPage.value = 1;
  chartLoading.value = true;
  loadStats();
  loadActivity();
}

function selectCustomRange(value: CustomRange) {
  customRange.value = value;
  selectRange('custom');
}

function rangeButtonClass(active: boolean) {
  return [
    'px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
    active
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
  ];
}

function applyFilters() {
  activityPage.value = 1;
  loadActivity();
}

function prevPage() {
  if (activityPage.value > 1) {
    activityPage.value--;
    loadActivity();
  }
}

function nextPage() {
  if (activityPage.value < activityTotalPages.value) {
    activityPage.value++;
    loadActivity();
  }
}

onMounted(async () => {
  await Promise.all([loadStats(), loadActivity()]);
});

useActivityStream(() => {
  loadStats();
  loadActivity();
});

function resultBadgeVariant(result: string) {
  switch (result) {
    case 'APPROVED':
      return 'success' as const;
    case 'DENIED':
      return 'destructive' as const;
    default:
      return 'secondary' as const;
  }
}
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-6">
      {{ t('dashboard.title') }}
    </h1>

    <div v-if="loading" class="text-muted-foreground">
      {{ t('dashboard.loading') }}
    </div>

    <template v-else-if="stats">
      <!-- Stat cards -->
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard
          :title="t('dashboard.activeSessions')"
          :value="stats.activeSessions"
          :tooltip="t('dashboard.activeSessionsHelp')"
        >
          <template #icon>
            <Activity class="w-5 h-5 text-muted-foreground shrink-0" />
          </template>
        </StatCard>
        <StatCard
          :title="t('dashboard.activeConnections')"
          :value="stats.activeConnections"
          :description="t('dashboard.total', stats.totalConnections)"
          :tooltip="t('dashboard.activeConnectionsHelp')"
        >
          <template #icon>
            <Link2 class="w-5 h-5 text-muted-foreground shrink-0" />
          </template>
        </StatCard>
        <StatCard
          :title="t('dashboard.actions24h')"
          :value="stats.signingActions24h"
          :tooltip="t('dashboard.actions24hHelp')"
        >
          <template #icon>
            <PenLine class="w-5 h-5 text-muted-foreground shrink-0" />
          </template>
        </StatCard>
        <StatCard
          :title="t('dashboard.actions7d')"
          :value="stats.signingActions7d"
          :tooltip="t('dashboard.actions7dHelp')"
        >
          <template #icon>
            <BarChart3 class="w-5 h-5 text-muted-foreground shrink-0" />
          </template>
        </StatCard>
      </div>

      <!-- Period, for both columns -->
      <div
        role="group"
        :aria-label="t('dashboard.period')"
        class="flex flex-wrap items-center justify-end gap-1 mb-4"
      >
        <span class="text-xs text-muted-foreground mr-2">{{ t('dashboard.view') }}</span>
        <button
          v-for="preset in DASHBOARD_PRESETS"
          :key="preset"
          type="button"
          :aria-pressed="range === preset"
          :class="rangeButtonClass(range === preset)"
          @click="selectRange(preset)"
        >
          {{ t(`dashboard.presets.${preset}`) }}
        </button>
        <DateRangePicker
          :model-value="customRange"
          :min="oldestDate"
          :max="today"
          :date-format="settings.dateFormat"
          @update:model-value="selectCustomRange"
        >
          <button
            type="button"
            :class="[...rangeButtonClass(range === 'custom'), 'inline-flex items-center gap-1.5']"
          >
            <CalendarDays class="w-3.5 h-3.5" />
            {{ range === 'custom' ? customDescription : t('dashboard.customPeriod') }}
          </button>
        </DateRangePicker>
      </div>

      <!-- Two-column layout: charts left, activity right -->
      <div class="grid grid-cols-1 xl:grid-cols-[1fr_420px] gap-6">
        <!-- LEFT: Charts -->
        <div class="space-y-6 min-w-0">
          <Card v-if="chartError">
            <p class="text-sm text-muted-foreground py-6 text-center">
              {{ t('dashboard.periodLoadFailed') }}
            </p>
          </Card>
          <div
            v-else
            :class="[
              'transition-opacity duration-200',
              chartLoading ? 'opacity-40 pointer-events-none' : '',
            ]"
          >
            <!-- Activity over time -->
            <Card class="mb-6">
              <div class="flex flex-wrap items-center justify-between gap-x-3 mb-4">
                <h2 class="text-lg font-semibold whitespace-nowrap">
                  {{ t('dashboard.signingActivity') }}
                </h2>
                <span class="text-xs text-muted-foreground text-right">
                  {{ periodDescription }}, {{ t(`dashboard.units.${stats.bucketUnit}`) }}
                </span>
              </div>
              <div
                v-if="stats.activityBuckets.every((d) => d.count === 0)"
                class="text-sm text-muted-foreground py-6 text-center"
              >
                {{ t('dashboard.noSigningActivityInPeriod') }}
              </div>
              <ActivityLineChart v-else :data="stats.activityBuckets" />
            </Card>

            <!-- Method + Kind side by side -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Card>
                <div class="flex flex-wrap items-center justify-between gap-x-3 mb-4">
                  <h2 class="text-lg font-semibold whitespace-nowrap">
                    {{ t('dashboard.byMethod') }}
                  </h2>
                  <span class="text-xs text-muted-foreground text-right">{{
                    periodDescription
                  }}</span>
                </div>
                <div
                  v-if="Object.keys(stats.signingByMethod).length === 0"
                  class="text-sm text-muted-foreground py-6 text-center"
                >
                  {{ t('dashboard.noSigningActivity') }}
                </div>
                <MethodBarChart v-else :data="stats.signingByMethod" />
              </Card>

              <Card>
                <div class="flex flex-wrap items-center justify-between gap-x-3 mb-4">
                  <h2 class="text-lg font-semibold whitespace-nowrap">
                    {{ t('dashboard.byKind') }}
                  </h2>
                  <span class="text-xs text-muted-foreground text-right">{{
                    periodDescription
                  }}</span>
                </div>
                <div
                  v-if="Object.keys(stats.signingByKind).length === 0"
                  class="text-sm text-muted-foreground py-6 text-center"
                >
                  {{ t('dashboard.noEventSigning') }}
                </div>
                <KindDoughnutChart v-else :data="stats.signingByKind" />
              </Card>
            </div>
          </div>
        </div>

        <!-- RIGHT: Activity feed -->
        <Card class="h-fit">
          <div class="flex flex-wrap items-center justify-between gap-x-3 mb-4">
            <h2 class="text-lg font-semibold whitespace-nowrap">
              {{ t('dashboard.recentActivity') }}
            </h2>
            <span class="text-xs text-muted-foreground text-right">
              {{ periodDescription }} · {{ t('dashboard.total', activityTotal) }}
            </span>
          </div>

          <!-- Filters -->
          <div class="flex gap-2 mb-4">
            <select
              v-model="filterConnection"
              class="flex-1 min-w-0 rounded-lg border border-border bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring truncate"
              @change="applyFilters"
            >
              <option value="">
                {{ t('dashboard.allConnections') }}
              </option>
              <option v-for="name in stats.connectionNames" :key="name" :value="name">
                {{ name }}
              </option>
            </select>
            <select
              v-model="filterMethod"
              class="flex-1 min-w-0 rounded-lg border border-border bg-background px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring truncate"
              @change="applyFilters"
            >
              <option value="">
                {{ t('dashboard.allMethods') }}
              </option>
              <option v-for="m in stats.methods" :key="m" :value="m">
                {{ m }}
              </option>
            </select>
          </div>

          <!-- List -->
          <div :class="['transition-opacity duration-150', activityLoading ? 'opacity-40' : '']">
            <div
              v-if="activityData.length === 0"
              class="text-sm text-muted-foreground py-6 text-center"
            >
              {{ t('dashboard.noActivityInPeriod') }}
            </div>
            <div v-else class="divide-y divide-border/50">
              <div
                v-for="item in activityData"
                :key="item.id"
                class="py-2.5 flex items-start justify-between gap-3"
              >
                <div class="min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <Badge :variant="resultBadgeVariant(item.result)" class="text-[10px]">
                      {{ statusText(item.result) }}
                    </Badge>
                    <span class="text-xs font-mono truncate">
                      {{ item.method }}{{ item.eventKind != null ? `:${item.eventKind}` : '' }}
                    </span>
                  </div>
                  <p class="text-xs text-muted-foreground mt-0.5 truncate">
                    {{ item.connectionName }}
                  </p>
                </div>
                <span class="text-[11px] text-muted-foreground shrink-0 whitespace-nowrap">
                  {{ formatDateTime(item.timestamp) }}
                </span>
              </div>
            </div>
          </div>

          <!-- Pagination -->
          <div
            v-if="activityTotalPages > 1"
            class="flex items-center justify-between mt-4 pt-3 border-t border-border"
          >
            <span class="text-xs text-muted-foreground">
              {{ t('dashboard.page', { page: activityPage, pages: activityTotalPages }) }}
            </span>
            <div class="flex gap-1">
              <Button variant="outline" size="sm" :disabled="activityPage <= 1" @click="prevPage">
                <ChevronLeft class="w-4 h-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                :disabled="activityPage >= activityTotalPages"
                @click="nextPage"
              >
                <ChevronRight class="w-4 h-4" />
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </template>

    <Card v-else>
      <p class="text-muted-foreground">
        {{ t('dashboard.loadFailed') }}
      </p>
    </Card>
  </div>
</template>
