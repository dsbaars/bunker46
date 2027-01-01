<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { continueAfterLogin } from '@/router';
import { useAuthStore } from '@/stores/auth';
import { useSettingsStore } from '@/stores/settings';
import { useAuthConfig } from '@/composables/useAuthConfig';
import { api } from '@/lib/api';
import type { UserProfileDto } from '@bunker46/shared-types';
import {
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';
import Card from '@/components/ui/Card.vue';
import { errorText } from '@/lib/errors';

const { t } = useI18n();

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const totpJustEnabled = ref(false);
const settings = useSettingsStore();
const { config: authConfig, load: loadAuthConfig } = useAuthConfig();

onMounted(() => {
  loadAuthConfig();
  if (route.query.totpEnabled === '1') {
    totpJustEnabled.value = true;
    router.replace({ path: '/login' });
  }
});

const username = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);

const passkeyUsername = ref('');
const passkeyError = ref('');
const passkeyLoading = ref(false);
const showPasskeyForm = ref(false);

/** Normalize token keys from API (camelCase or snake_case). */
function tokensFrom(res: Record<string, unknown>): { accessToken?: string } {
  // The refresh token is delivered as an httpOnly cookie by the server, never in the JSON body.
  const accessToken = (res.accessToken as string) ?? (res.access_token as string);
  return { accessToken };
}

async function handleLogin() {
  error.value = '';
  loading.value = true;
  try {
    const res = await api.post<Record<string, unknown>>('/auth/login', {
      username: username.value,
      password: password.value,
    });

    const partialToken = (res.partialToken as string) ?? (res.partial_token as string);
    const requiresTotp = res.requiresTotp === true || res.requires_totp === true;
    if (requiresTotp && partialToken) {
      auth.setRequiresTotp(partialToken);
      router.push('/2fa/verify');
      return;
    }

    const { accessToken } = tokensFrom(res);
    if (!accessToken) {
      error.value = t('errors.invalidResponse');
      return;
    }

    auth.setTokens(accessToken);
    try {
      const profile = await api.get<UserProfileDto>('/users/me');
      auth.setUser(profile);
      await settings.load(accessToken);
      continueAfterLogin();
    } catch {
      await auth.logout();
      error.value = t('errors.sessionNotVerified');
    }
  } catch (err) {
    error.value = errorText(err, 'login.errors.failed');
  } finally {
    loading.value = false;
  }
}

/** Usernameless: no username, browser shows passkey picker. */
async function handlePasskeyLogin() {
  passkeyError.value = '';
  passkeyLoading.value = true;
  try {
    const payload =
      showPasskeyForm.value && passkeyUsername.value.trim()
        ? { username: passkeyUsername.value.trim() }
        : {};
    const opts = await api.post<{ options: unknown; userId?: string }>(
      '/auth/passkey/login/options',
      payload,
    );
    const options = opts.options;
    const userId = opts.userId;
    if (!options) {
      passkeyError.value = t('errors.invalidResponse');
      return;
    }
    const authResp = await startAuthentication({
      optionsJSON: options as PublicKeyCredentialRequestOptionsJSON,
    });
    const verifyPayload = userId ? { userId, response: authResp } : { response: authResp };
    const res = await api.post<Record<string, unknown>>(
      '/auth/passkey/login/verify',
      verifyPayload,
    );

    const verified = res.verified === true;
    const { accessToken } = tokensFrom(res);
    if (verified && accessToken) {
      auth.setTokens(accessToken);
      try {
        const profile = await api.get<UserProfileDto>('/users/me');
        auth.setUser(profile);
        await settings.load(accessToken);
        continueAfterLogin();
      } catch {
        await auth.logout();
        passkeyError.value = t('errors.sessionNotVerified');
      }
      return;
    }

    passkeyError.value = t('login.errors.passkeyVerification');
  } catch (err) {
    passkeyError.value = errorText(err, 'login.errors.passkeyFailed');
  } finally {
    passkeyLoading.value = false;
  }
}
</script>

<template>
  <div class="w-full max-w-md mx-auto">
    <div
      v-if="authConfig?.loginNotice"
      class="mb-6 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
    >
      {{ authConfig.loginNotice }}
    </div>
    <div class="text-center mb-8">
      <img
        src="/logo.webp"
        alt="Bunker46"
        class="w-16 h-16 rounded-2xl object-contain mx-auto mb-4"
      />
      <h1 class="text-2xl font-bold">
        {{ t('login.title') }}
      </h1>
      <p class="text-muted-foreground mt-2">
        {{ t('login.subtitle') }}
      </p>
    </div>

    <Card>
      <p
        v-if="totpJustEnabled"
        class="mb-4 text-sm text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800 rounded-lg px-3 py-2"
      >
        {{ t('login.totpEnabled') }}
      </p>
      <form class="space-y-4" @submit.prevent="handleLogin">
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('common.username') }}</label>
          <Input
            v-model="username"
            :placeholder="t('login.usernamePlaceholder')"
            autocomplete="username"
          />
        </div>
        <div>
          <label class="text-sm font-medium mb-1.5 block">{{ t('common.password') }}</label>
          <Input
            v-model="password"
            type="password"
            :placeholder="t('login.passwordPlaceholder')"
            autocomplete="current-password"
          />
        </div>
        <p v-if="error" class="text-sm text-destructive">
          {{ error }}
        </p>
        <Button :loading="loading" class="w-full">
          {{ t('login.submit') }}
        </Button>
      </form>

      <div class="relative my-4">
        <div class="absolute inset-0 flex items-center">
          <div class="w-full border-t border-border" />
        </div>
        <div class="relative flex justify-center text-xs text-muted-foreground">
          <span class="bg-card px-2">{{ t('login.or') }}</span>
        </div>
      </div>

      <div class="space-y-3">
        <Button
          variant="outline"
          class="w-full"
          :loading="passkeyLoading"
          @click="handlePasskeyLogin"
        >
          {{ t('login.passkey') }}
        </Button>
        <button
          type="button"
          class="text-xs text-muted-foreground hover:text-foreground"
          @click="showPasskeyForm = !showPasskeyForm"
        >
          {{ t(showPasskeyForm ? 'login.hideUsername' : 'login.useUsername') }}
        </button>
        <div v-if="showPasskeyForm" class="flex gap-2 items-end">
          <Input
            v-model="passkeyUsername"
            :placeholder="t('login.passkeyUsernamePlaceholder')"
            autocomplete="username"
            class="flex-1"
          />
          <Button variant="outline" :loading="passkeyLoading" @click="handlePasskeyLogin">
            {{ t('common.continue') }}
          </Button>
        </div>
        <p v-if="passkeyError" class="text-sm text-destructive">
          {{ passkeyError }}
        </p>
      </div>

      <div
        v-if="authConfig?.registrationEnabled !== false"
        class="mt-4 text-center text-sm text-muted-foreground"
      >
        <i18n-t keypath="login.noAccount" scope="global">
          <template #register>
            <router-link to="/register" class="text-primary hover:underline">{{
              t('login.register')
            }}</router-link>
          </template>
        </i18n-t>
      </div>
    </Card>
  </div>
</template>
