<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  DateRangeFieldInput,
  DateRangeFieldRoot,
  PopoverArrow,
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
  RangeCalendarCell,
  RangeCalendarCellTrigger,
  RangeCalendarGrid,
  RangeCalendarGridBody,
  RangeCalendarGridHead,
  RangeCalendarGridRow,
  RangeCalendarHeadCell,
  RangeCalendarHeader,
  RangeCalendarHeading,
  RangeCalendarNext,
  RangeCalendarPrev,
  RangeCalendarRoot,
  type DateRange,
} from 'reka-ui';
import { getDayOfWeek, parseDate } from '@internationalized/date';
import { ChevronLeft, ChevronRight } from '@lucide/vue';
import type { CustomRange } from '@bunker46/shared-types';
import Button from '@/components/ui/Button.vue';
import { locale } from '@/i18n';

const { t } = useI18n();

const props = defineProps<{
  /** The applied period, or null when there is none. */
  modelValue: CustomRange | null;
  /** First and last date that can be chosen (YYYY-MM-DD). */
  min: string;
  max: string;
  /** The user's date format setting. */
  dateFormat: string;
}>();

const emit = defineEmits<{ 'update:modelValue': [value: CustomRange] }>();

const open = ref(false);
// What is being chosen. It only becomes the period with Apply. A shallowRef, because the calendar
// dates are class instances with private fields.
const draft = shallowRef<DateRange>({ start: undefined, end: undefined });
// What the calendar shows. The calendar rewrites a period without a start, or with the dates in the
// wrong order, which would clear the other date while the user is still typing. So it only gets
// complete periods from the field. This is also why DateRangePicker of reka-ui does not fit here.
const calendarValue = shallowRef<DateRange>(draft.value);

const minValue = computed(() => parseDate(props.min));
const maxValue = computed(() => parseDate(props.max));

// For a fixed format, an English locale that writes dates in that order.
const fieldLocale = computed(() => {
  if (props.dateFormat === 'locale') return locale.value;
  if (props.dateFormat === 'DD/MM/YYYY') return 'en-GB';
  if (props.dateFormat === 'YYYY-MM-DD') return 'en-CA';
  return 'en-US';
});
const weekStartsOn = computed(() => {
  // The place of a Sunday in the week tells on which day the week starts.
  const sunday = parseDate('2026-01-04');
  return ((7 - getDayOfWeek(sunday, fieldLocale.value)) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
});

const valid = computed(() => {
  const { start, end } = draft.value;
  return (
    !!start &&
    !!end &&
    start.compare(minValue.value) >= 0 &&
    end.compare(maxValue.value) <= 0 &&
    start.compare(end) <= 0
  );
});

// Forget dates that were chosen but not applied.
watch(open, (isOpen) => {
  if (!isOpen) return;
  const value = props.modelValue;
  draft.value = {
    start: value ? parseDate(value.from) : undefined,
    end: value ? parseDate(value.to) : undefined,
  };
  calendarValue.value = draft.value;
});

function onFieldChange(value: DateRange) {
  draft.value = value;
  if (valid.value) calendarValue.value = value;
}

function onCalendarChange(value: DateRange) {
  draft.value = value;
  calendarValue.value = value;
}

function apply() {
  const { start, end } = draft.value;
  if (!valid.value || !start || !end) return;
  emit('update:modelValue', { from: start.toString(), to: end.toString() });
  open.value = false;
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <slot />
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        align="end"
        :side-offset="6"
        :collision-padding="8"
        :aria-label="t('dateRange.choose')"
        class="z-50 w-72 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-lg"
      >
        <DateRangeFieldRoot
          v-slot="{ segments }"
          :model-value="draft"
          :default-placeholder="maxValue"
          :min-value="minValue"
          :max-value="maxValue"
          :locale="fieldLocale"
          :aria-label="t('dateRange.period')"
          class="mb-3 flex items-center justify-between rounded-md border border-input bg-background px-2 py-1.5 text-sm tabular-nums data-[invalid]:border-destructive"
          @update:model-value="onFieldChange"
        >
          <div v-for="type in ['start', 'end'] as const" :key="type" class="flex items-center">
            <span v-if="type === 'end'" class="mr-3 text-muted-foreground" aria-hidden="true"
              >–</span
            >
            <template v-for="(segment, i) in segments[type]" :key="`${segment.part}-${i}`">
              <DateRangeFieldInput
                :part="segment.part"
                :type="type"
                :class="
                  segment.part === 'literal'
                    ? 'text-muted-foreground'
                    : 'rounded-sm px-0.5 focus:bg-primary focus:text-primary-foreground focus:outline-none data-[placeholder]:text-muted-foreground focus:data-[placeholder]:text-primary-foreground'
                "
              >
                {{ segment.value }}
              </DateRangeFieldInput>
            </template>
          </div>
        </DateRangeFieldRoot>

        <RangeCalendarRoot
          v-slot="{ weekDays, grid }"
          :model-value="calendarValue"
          :default-placeholder="maxValue"
          :min-value="minValue"
          :max-value="maxValue"
          :locale="locale"
          :week-starts-on="weekStartsOn"
          weekday-format="short"
          @update:model-value="onCalendarChange"
        >
          <RangeCalendarHeader class="mb-2 flex items-center justify-between">
            <RangeCalendarPrev
              class="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronLeft class="h-4 w-4" />
            </RangeCalendarPrev>
            <RangeCalendarHeading class="text-sm font-medium" />
            <RangeCalendarNext
              class="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
            >
              <ChevronRight class="h-4 w-4" />
            </RangeCalendarNext>
          </RangeCalendarHeader>

          <RangeCalendarGrid
            v-for="month in grid"
            :key="month.value.toString()"
            class="w-full border-collapse select-none"
          >
            <RangeCalendarGridHead>
              <RangeCalendarGridRow class="flex">
                <RangeCalendarHeadCell
                  v-for="day in weekDays"
                  :key="day"
                  class="flex-1 pb-1 text-center text-[11px] font-normal text-muted-foreground"
                >
                  {{ day }}
                </RangeCalendarHeadCell>
              </RangeCalendarGridRow>
            </RangeCalendarGridHead>
            <RangeCalendarGridBody>
              <RangeCalendarGridRow
                v-for="(week, i) in month.rows"
                :key="`week-${i}`"
                class="mt-0.5 flex"
              >
                <RangeCalendarCell
                  v-for="date in week"
                  :key="date.toString()"
                  :date="date"
                  class="flex-1 text-center"
                >
                  <RangeCalendarCellTrigger
                    :day="date"
                    :month="month.value"
                    class="flex h-8 w-full cursor-pointer items-center justify-center rounded-md text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[today]:font-bold data-[today]:underline data-[outside-view]:pointer-events-none data-[outside-view]:opacity-0 data-[highlighted]:rounded-none data-[highlighted]:bg-primary/20 data-[selected]:rounded-none data-[selected]:bg-primary/20 data-[selection-start]:rounded-l-md data-[selection-start]:bg-primary data-[selection-start]:text-primary-foreground data-[selection-end]:rounded-r-md data-[selection-end]:bg-primary data-[selection-end]:text-primary-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-30"
                  />
                </RangeCalendarCell>
              </RangeCalendarGridRow>
            </RangeCalendarGridBody>
          </RangeCalendarGrid>
        </RangeCalendarRoot>

        <div class="mt-3 flex justify-end gap-2">
          <Button variant="ghost" size="sm" @click="open = false">
            {{ t('common.cancel') }}
          </Button>
          <Button size="sm" :disabled="!valid" @click="apply">
            {{ t('dateRange.apply') }}
          </Button>
        </div>
        <PopoverArrow class="fill-border" />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
