<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';
import type { MessageKey } from '@/i18n';
import { errorText } from '@/lib/errors';

/** A change that needs the current password of the user. */
export interface PasswordRequest {
  title: MessageKey;
  help: MessageKey;
  /** Text for an error that has no translation of its own. */
  failed: MessageKey;
  destructive?: boolean;
  /** Makes the change. The dialog stays open when it fails, for example on a wrong password. */
  run: (password: string) => Promise<void>;
}

const request = defineModel<PasswordRequest | null>({ required: true });

const { t } = useI18n();
const password = ref('');
const error = ref('');
const loading = ref(false);

watch(request, () => {
  password.value = '';
  error.value = '';
  loading.value = false;
});

async function submit() {
  if (!request.value || loading.value) return;
  // Cancelling does not stop the change, and another dialog can be open when it is done.
  const current = request.value;
  const isOpen = () => request.value === current;
  error.value = '';
  loading.value = true;
  try {
    await current.run(password.value);
    if (isOpen()) request.value = null;
  } catch (err) {
    if (isOpen()) error.value = errorText(err, current.failed);
  } finally {
    if (isOpen()) loading.value = false;
  }
}
</script>

<template>
  <AlertDialog :open="request !== null" @update:open="(open) => !open && (request = null)">
    <AlertDialogContent v-if="request">
      <form @submit.prevent="submit">
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t(request.title) }}</AlertDialogTitle>
          <AlertDialogDescription>{{ t(request.help) }}</AlertDialogDescription>
        </AlertDialogHeader>
        <label for="confirm-password" class="text-sm font-medium mb-1.5 block">{{
          t('security.password.current')
        }}</label>
        <Input
          id="confirm-password"
          v-model="password"
          type="password"
          autocomplete="current-password"
        />
        <p v-if="error" class="text-sm text-destructive mt-2">
          {{ error }}
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel type="button" />
          <Button
            size="sm"
            :variant="request.destructive ? 'destructive' : 'default'"
            :loading="loading"
            :disabled="!password"
          >
            {{ t('common.continue') }}
          </Button>
        </AlertDialogFooter>
      </form>
    </AlertDialogContent>
  </AlertDialog>
</template>
