<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import Button from '@/components/ui/Button.vue';

/** New recovery codes. They cannot be shown again, so only the button closes the dialog. */
const codes = defineModel<string[] | null>({ required: true });

const { t } = useI18n();
const copied = ref(false);
const copyFailed = ref(false);
// Browsers only offer the clipboard over HTTPS and on localhost.
const canCopy = !!navigator.clipboard;

watch(codes, () => {
  copied.value = false;
  copyFailed.value = false;
});

const text = () => `${(codes.value ?? []).join('\n')}\n`;

async function copy() {
  try {
    await navigator.clipboard.writeText(text());
    copied.value = true;
    copyFailed.value = false;
  } catch {
    copyFailed.value = true;
  }
}

function download() {
  const url = URL.createObjectURL(new Blob([text()], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'bunker46-recovery-codes.txt';
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <AlertDialog :open="codes !== null">
    <AlertDialogContent v-if="codes">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('security.recovery.title') }}</AlertDialogTitle>
        <AlertDialogDescription>{{ t('security.recovery.help') }}</AlertDialogDescription>
      </AlertDialogHeader>
      <ul
        data-testid="recovery-codes"
        class="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg border border-border bg-muted/30 p-4 font-mono text-sm text-center"
      >
        <li v-for="code in codes" :key="code">
          {{ code }}
        </li>
      </ul>
      <div class="flex gap-2 mt-4">
        <Button v-if="canCopy" variant="outline" size="sm" @click="copy">
          {{ t(copied ? 'security.recovery.copied' : 'security.recovery.copy') }}
        </Button>
        <Button variant="outline" size="sm" @click="download">
          {{ t('security.recovery.download') }}
        </Button>
      </div>
      <p v-if="copyFailed" class="text-sm text-destructive mt-2">
        {{ t('security.recovery.errors.copy') }}
      </p>
      <AlertDialogFooter>
        <AlertDialogAction @click="codes = null">
          {{ t('security.recovery.done') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
