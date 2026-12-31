import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { CustomRange } from '@bunker46/shared-types';
import { applyLanguage } from '@/i18n';
import DateRangePicker from './DateRangePicker.vue';

enableAutoUnmount(afterEach);

// jsdom does not have it, and the popover needs it to find its position.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

async function openPicker(modelValue: CustomRange | null = null, dateFormat = 'DD/MM/YYYY') {
  const wrapper = mount(DateRangePicker, {
    attachTo: document.body,
    props: { modelValue, min: '2026-11-10', max: '2026-12-20', dateFormat },
    slots: { default: '<button type="button">Custom</button>' },
  });
  await wrapper.get('button').trigger('click');
  await flushPromises();
  return wrapper;
}

const day = (date: string) =>
  document.querySelector<HTMLElement>(`[data-value="${date}"]:not([data-outside-view])`)!;
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;

async function click(el: HTMLElement) {
  el.click();
  await flushPromises();
}

describe('DateRangePicker', () => {
  it('opens on the last month and applies the chosen days', async () => {
    const wrapper = await openPicker();
    expect(button('Apply').disabled).toBe(true);

    await click(day('2026-12-03'));
    expect(button('Apply').disabled).toBe(true);
    await click(day('2026-12-15'));
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();

    await click(button('Apply'));
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [{ from: '2026-12-03', to: '2026-12-15' }],
    ]);
    expect(day('2026-12-03')).toBeNull();
  });

  it('does not offer days outside the history', async () => {
    await openPicker();
    expect(day('2026-12-20').hasAttribute('data-disabled')).toBe(false);
    expect(day('2026-12-21').hasAttribute('data-disabled')).toBe(true);
  });

  it('refuses a period that starts before the history', async () => {
    await openPicker({ from: '2026-11-01', to: '2026-12-05' });
    expect(button('Apply').disabled).toBe(true);
  });

  it('keeps the other date while one is being typed', async () => {
    const wrapper = await openPicker({ from: '2026-12-03', to: '2026-12-15' });
    const segments = document.querySelectorAll<HTMLElement>(
      '[data-reka-date-range-field-segment-type="start"][contenteditable]',
    );
    // DD/MM/YYYY: 20/11/2026
    segments[0]!.focus();
    for (const key of '20112026') {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await flushPromises();
    }
    await click(button('Apply'));
    expect(wrapper.emitted('update:modelValue')).toEqual([
      [{ from: '2026-11-20', to: '2026-12-15' }],
    ]);
  });

  it('writes the dates in the order of the date format setting', async () => {
    const field = () => document.querySelector('[aria-label="Period"]')!.textContent;
    await openPicker({ from: '2026-12-03', to: '2026-12-15' });
    expect(field()?.replace(/\s/g, '')).toContain('3/12/2026');
  });

  describe('in another language', () => {
    const field = () =>
      document.querySelector('[aria-label="Zeitraum"]')!.textContent!.replace(/\s/g, '');
    const weekDays = () => [...document.querySelectorAll('th')].map((th) => th.textContent?.trim());
    const range = { from: '2026-12-03', to: '2026-12-15' };

    beforeEach(() => applyLanguage('de'));
    afterEach(() => applyLanguage('en'));

    it('follows the locale', async () => {
      await openPicker(range, 'locale');
      expect(field()).toContain('3.12.2026');
      expect(weekDays()[0]).toBe('Mo');
      expect(document.body.textContent).toContain('Dezember 2026');
    });

    it('keeps the order of a fixed format', async () => {
      await openPicker(range, 'MM/DD/YYYY');
      expect(field()).toContain('12/3/2026');
      expect(weekDays()[0]).toBe('So');
      expect(document.body.textContent).toContain('Dezember 2026');
    });
  });
});
