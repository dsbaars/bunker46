<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { continueAfterLogin } from '@/router';
import { useAuthStore } from '@/stores/auth';
import { useSettingsStore } from '@/stores/settings';
import { api } from '@/lib/api';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';
import Card from '@/components/ui/Card.vue';
import { errorText } from '@/lib/errors';

const { t } = useI18n();

const auth = useAuthStore();
const settings = useSettingsStore();

const RECOVERY_CODE_FORMAT = 'XXXX-XXXX-XXXX-XXXX';

const code = ref('');
const error = ref('');
const loading = ref(false);
const useRecoveryCode = ref(false);

function switchMethod() {
  useRecoveryCode.value = !useRecoveryCode.value;
  code.value = '';
  error.value = '';
}

async function handleVerify() {
  error.value = '';
  loading.value = true;
  try {
    const res = useRecoveryCode.value
      ? await api.post<{ accessToken: string }>('/auth/totp/recover', { recoveryCode: code.value })
      : await api.post<{ accessToken: string }>('/auth/totp/verify', { code: code.value });
    auth.setTokens(res.accessToken);
    const profile = await api.get<any>('/users/me');
    auth.setUser(profile);
    await settings.load(res.accessToken);
    continueAfterLogin();
  } catch (err) {
    error.value = errorText(err, 'totpVerify.errors.invalidCode');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="w-full max-w-md mx-auto">
    <div class="text-center mb-8">
      <h1 class="text-2xl font-bold">
        {{ t('totpVerify.title') }}
      </h1>
      <p class="text-muted-foreground mt-2">
        {{ t(useRecoveryCode ? 'totpVerify.recoverySubtitle' : 'totpVerify.subtitle') }}
      </p>
    </div>

    <Card>
      <form class="space-y-4" @submit.prevent="handleVerify">
        <div v-if="useRecoveryCode">
          <label for="recovery-code" class="text-sm font-medium mb-1.5 block">{{
            t('totpVerify.recoveryCode')
          }}</label>
          <Input
            id="recovery-code"
            v-model="code"
            :placeholder="RECOVERY_CODE_FORMAT"
            class="text-center font-mono"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
          />
        </div>
        <div v-else>
          <label class="text-sm font-medium mb-1.5 block">{{ t('totpVerify.code') }}</label>
          <Input
            v-model="code"
            placeholder="000000"
            class="text-center text-2xl tracking-widest"
            maxlength="6"
            autocomplete="one-time-code"
          />
        </div>
        <p v-if="error" class="text-sm text-destructive">
          {{ error }}
        </p>
        <Button :loading="loading" class="w-full">
          {{ t('common.verify') }}
        </Button>
      </form>
      <button
        type="button"
        class="mt-4 w-full text-center text-sm text-muted-foreground hover:text-foreground cursor-pointer"
        @click="switchMethod"
      >
        {{ t(useRecoveryCode ? 'totpVerify.useApp' : 'totpVerify.useRecoveryCode') }}
      </button>
    </Card>
  </div>
</template>
