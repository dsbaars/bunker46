<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { continueAfterLogin } from '@/router';
import { useAuthStore } from '@/stores/auth';
import { useSettingsStore } from '@/stores/settings';
import { useAuthConfig } from '@/composables/useAuthConfig';
import { api } from '@/lib/api';
import Button from '@/components/ui/Button.vue';
import Input from '@/components/ui/Input.vue';
import Card from '@/components/ui/Card.vue';
import { errorText } from '@/lib/errors';

const { t } = useI18n();

const router = useRouter();
const auth = useAuthStore();
const settings = useSettingsStore();
const { config: authConfig, load: loadAuthConfig } = useAuthConfig();

const configLoaded = ref(false);
onMounted(async () => {
  await loadAuthConfig();
  configLoaded.value = true;
  if (authConfig.value?.registrationEnabled === false) {
    router.replace('/login');
  }
});

const username = ref('');
const password = ref('');
const confirmPassword = ref('');
const error = ref('');
const loading = ref(false);

function tokensFrom(res: Record<string, unknown>): { accessToken?: string } {
  // The refresh token is delivered as an httpOnly cookie by the server, never in the JSON body.
  const accessToken = (res.accessToken as string) ?? (res.access_token as string);
  return { accessToken };
}

async function handleRegister() {
  if (password.value !== confirmPassword.value) {
    error.value = t('register.errors.passwordMismatch');
    return;
  }
  error.value = '';
  loading.value = true;
  try {
    const res = await api.post<Record<string, unknown>>('/auth/register', {
      username: username.value,
      password: password.value,
    });
    const { accessToken } = tokensFrom(res);
    if (accessToken) {
      auth.setTokens(accessToken);
      await settings.load(accessToken);
      continueAfterLogin();
      return;
    }
    error.value = t('errors.invalidResponse');
  } catch (err) {
    error.value = errorText(err, 'register.errors.failed');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div
    v-if="!configLoaded || authConfig?.registrationEnabled !== false"
    class="w-full max-w-md mx-auto"
  >
    <div v-if="!configLoaded" class="text-center py-12 text-muted-foreground">
      {{ t('common.loading') }}
    </div>
    <template v-else>
      <div class="text-center mb-8">
        <h1 class="text-2xl font-bold">
          {{ t('register.title') }}
        </h1>
        <p class="text-muted-foreground mt-2">
          {{ t('register.subtitle') }}
        </p>
      </div>

      <div
        v-if="authConfig?.loginNotice"
        class="mb-6 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
      >
        {{ authConfig.loginNotice }}
      </div>

      <Card>
        <form class="space-y-4" @submit.prevent="handleRegister">
          <div>
            <label class="text-sm font-medium mb-1.5 block">{{ t('common.username') }}</label>
            <Input
              v-model="username"
              :placeholder="t('register.usernamePlaceholder')"
              autocomplete="username"
            />
          </div>
          <div>
            <label class="text-sm font-medium mb-1.5 block">{{ t('common.password') }}</label>
            <Input
              v-model="password"
              type="password"
              :placeholder="t('register.passwordPlaceholder')"
              autocomplete="new-password"
            />
          </div>
          <div>
            <label class="text-sm font-medium mb-1.5 block">{{
              t('register.confirmPassword')
            }}</label>
            <Input
              v-model="confirmPassword"
              type="password"
              :placeholder="t('register.confirmPasswordPlaceholder')"
              autocomplete="new-password"
            />
          </div>
          <p v-if="error" class="text-sm text-destructive">
            {{ error }}
          </p>
          <Button :loading="loading" class="w-full">
            {{ t('register.submit') }}
          </Button>
        </form>

        <div class="mt-4 text-center text-sm text-muted-foreground">
          <i18n-t keypath="register.haveAccount" scope="global">
            <template #signIn>
              <router-link to="/login" class="text-primary hover:underline">{{
                t('register.signIn')
              }}</router-link>
            </template>
          </i18n-t>
        </div>
      </Card>
    </template>
  </div>
</template>
