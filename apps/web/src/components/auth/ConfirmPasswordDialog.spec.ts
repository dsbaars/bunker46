import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { i18n } from '@/i18n';
import ConfirmPasswordDialog, { type PasswordRequest } from './ConfirmPasswordDialog.vue';

const makeRequest = (title: PasswordRequest['title'], run: PasswordRequest['run']) => ({
  title,
  help: 'security.totp.disableHelp' as const,
  failed: 'security.totp.errors.disable' as const,
  run,
});

describe('ConfirmPasswordDialog', () => {
  afterEach(() => (document.body.innerHTML = ''));

  it('leaves the next dialog alone when a cancelled change is done', async () => {
    const request = ref<PasswordRequest | null>(null);
    const app = createApp({
      render: () =>
        h(ConfirmPasswordDialog, {
          modelValue: request.value,
          'onUpdate:modelValue': (value: PasswordRequest | null) => (request.value = value),
        }),
    });
    app.use(i18n).mount(document.body.appendChild(document.createElement('div')));

    let finish!: () => void;
    const first = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    request.value = makeRequest('security.passkeys.delete', first);
    await nextTick();
    const input = document.querySelector<HTMLInputElement>('#confirm-password')!;
    input.value = 'secret';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(first).toHaveBeenCalledWith('secret');

    request.value = null;
    await nextTick();
    request.value = makeRequest('security.totp.disable', vi.fn());
    await nextTick();
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    expect(request.value?.title).toBe('security.totp.disable');
    expect(document.querySelector<HTMLInputElement>('#confirm-password')!.value).toBe('');
    app.unmount();
  });
});
