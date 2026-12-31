<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useSettingsStore } from '@/stores/settings';
import { useFormatting } from '@/composables/useFormatting';
import { startRegistration } from '@simplewebauthn/browser';
import Button from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import Input from '@/components/ui/Input.vue';
import Badge from '@/components/ui/Badge.vue';
import { ApiError, errorText } from '@/lib/errors';

const { t } = useI18n();

const router = useRouter();
const auth = useAuthStore();
const settingsStore = useSettingsStore();
const { formatDate } = useFormatting();

// TOTP state
const totpEnabled = ref(false);
const totpSetup = ref<{ secret: string; qrCodeDataUrl: string; otpauthUrl: string } | null>(null);
const totpCode = ref('');
const totpError = ref('');
const totpSuccess = ref('');
const totpLoading = ref(false);

// Passkey state
interface Passkey {
  id: string;
  name: string;
  createdAt: string;
}
const passkeys = ref<Passkey[]>([]);
const passkeyStatus = ref('');
const passkeyRegistered = ref(false);
const passkeyLoading = ref(false);

// Change password state
const currentPassword = ref('');
const newPassword = ref('');
const confirmNewPassword = ref('');
const passwordError = ref('');
const passwordSuccess = ref('');
const passwordLoading = ref(false);

// Session manager state
interface SessionItem {
  id: string;
  userAgent?: string;
  ipAddress?: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}
const sessions = ref<SessionItem[]>([]);
const sessionsLoading = ref(false);
const sessionsError = ref('');
const revokeOthersLoading = ref(false);

onMounted(async () => {
  if (auth.user) totpEnabled.value = auth.user.totpEnabled;
  await loadPasskeys();
  await loadSessions();
});

async function loadPasskeys() {
  try {
    passkeys.value = await api.get<Passkey[]>('/auth/passkey');
  } catch {
    // silent
  }
}

// TOTP
async function initTotpSetup() {
  totpError.value = '';
  totpSuccess.value = '';
  try {
    totpSetup.value = await api.post('/auth/totp/setup');
  } catch (err) {
    totpError.value = errorText(err, 'security.totp.errors.setUp');
  }
}

async function confirmTotp() {
  if (!totpSetup.value) return;
  totpError.value = '';
  totpLoading.value = true;
  try {
    const res = await api.post<{
      success: boolean;
      message?: string;
      code?: string;
      requireReauth?: boolean;
    }>('/auth/totp/enable', {
      secret: totpSetup.value.secret,
      code: totpCode.value,
    });
    if (res.success) {
      totpSetup.value = null;
      totpCode.value = '';
      if (res.requireReauth) {
        await auth.logout();
        router.push({ path: '/login', query: { totpEnabled: '1' } });
        return;
      }
      totpEnabled.value = true;
      totpSuccess.value = t('security.totp.enabled');
      if (auth.user) auth.setUser({ ...auth.user, totpEnabled: true });
    } else {
      totpError.value = errorText(
        new ApiError(res.message ?? '', 400, res.code),
        'totpVerify.errors.invalidCode',
      );
    }
  } catch (err) {
    totpError.value = errorText(err, 'security.totp.errors.enable');
  } finally {
    totpLoading.value = false;
  }
}

async function disableTotp() {
  totpError.value = '';
  totpSuccess.value = '';
  totpLoading.value = true;
  try {
    await api.delete('/auth/totp');
    totpEnabled.value = false;
    totpSuccess.value = t('security.totp.disabled');
    if (auth.user) auth.setUser({ ...auth.user, totpEnabled: false });
  } catch (err) {
    totpError.value = errorText(err, 'security.totp.errors.disable');
  } finally {
    totpLoading.value = false;
  }
}

function cancelTotpSetup() {
  totpSetup.value = null;
  totpCode.value = '';
  totpError.value = '';
}

// Passkeys
async function registerPasskey() {
  passkeyStatus.value = '';
  passkeyRegistered.value = false;
  passkeyLoading.value = true;
  try {
    const options = await api.get<any>('/auth/passkey/register/options');
    const attResp = await startRegistration({ optionsJSON: options });
    const result = await api.post<{ verified: boolean }>('/auth/passkey/register/verify', attResp);
    if (result.verified) {
      passkeyRegistered.value = true;
      passkeyStatus.value = t('security.passkeys.registered');
      await loadPasskeys();
    } else {
      passkeyStatus.value = t('security.passkeys.errors.verification');
    }
  } catch (err) {
    passkeyStatus.value = errorText(err, 'security.passkeys.errors.register');
  } finally {
    passkeyLoading.value = false;
  }
}

async function deletePasskey(id: string) {
  passkeyStatus.value = '';
  passkeyRegistered.value = false;
  try {
    await api.delete(`/auth/passkey/${id}`);
    await loadPasskeys();
  } catch (err) {
    passkeyStatus.value = errorText(err, 'security.passkeys.errors.delete');
  }
}

// Session manager
async function loadSessions() {
  sessionsError.value = '';
  sessionsLoading.value = true;
  try {
    sessions.value = await api.get<SessionItem[]>('/auth/sessions');
  } catch (err) {
    sessionsError.value = errorText(err, 'security.sessions.errors.load');
  } finally {
    sessionsLoading.value = false;
  }
}

function sessionLabel(session: SessionItem) {
  if (session.userAgent) {
    // Simple heuristic: try to show browser/device
    const ua = session.userAgent;
    if (ua.includes('Mobile')) return t('security.sessions.mobile');
    if (ua.includes('Chrome')) return 'Chrome';
    if (ua.includes('Firefox')) return 'Firefox';
    if (ua.includes('Safari') && !ua.includes('Chrome')) return 'Safari';
    if (ua.includes('Edge')) return 'Edge';
    return t('security.sessions.otherBrowser');
  }
  return t('security.sessions.unknown');
}

async function revokeSession(session: SessionItem) {
  sessionsError.value = '';
  try {
    await api.delete(`/auth/sessions/${session.id}`);
    if (session.current) {
      await auth.logout();
      settingsStore.clear();
      router.push('/login');
      return;
    }
    await loadSessions();
  } catch (err) {
    sessionsError.value = errorText(err, 'security.sessions.errors.revoke');
  }
}

async function revokeAllOtherSessions() {
  sessionsError.value = '';
  revokeOthersLoading.value = true;
  try {
    await api.delete('/auth/sessions/others');
    await loadSessions();
    // If no sessions left (e.g. JWT had no sessionId so backend revoked all), log out
    if (sessions.value.length === 0) {
      await auth.logout();
      settingsStore.clear();
      router.push('/login');
    }
  } catch (err) {
    sessionsError.value = errorText(err, 'security.sessions.errors.revokeOthers');
  } finally {
    revokeOthersLoading.value = false;
  }
}

const otherSessionsCount = () => sessions.value.filter((s) => !s.current).length;

// Change password
async function handleChangePassword() {
  passwordError.value = '';
  passwordSuccess.value = '';
  if (newPassword.value !== confirmNewPassword.value) {
    passwordError.value = t('security.password.errors.mismatch');
    return;
  }
  if (newPassword.value.length < 8) {
    passwordError.value = t('security.password.errors.tooShort');
    return;
  }
  passwordLoading.value = true;
  try {
    await api.patch('/users/me/password', {
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
    passwordSuccess.value = t('security.password.changed');
    currentPassword.value = '';
    newPassword.value = '';
    confirmNewPassword.value = '';
  } catch (err) {
    passwordError.value = errorText(err, 'security.password.errors.change');
  } finally {
    passwordLoading.value = false;
  }
}
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-6">
      {{ t('security.title') }}
    </h1>

    <div class="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-8">
      <div class="space-y-6 max-w-lg">
        <!-- TOTP -->
        <Card>
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-lg font-semibold">
              {{ t('security.totp.title') }}
            </h2>
            <Badge :variant="totpEnabled ? 'default' : 'secondary'">
              {{ t(totpEnabled ? 'common.enabled' : 'common.disabled') }}
            </Badge>
          </div>

          <p class="text-sm text-muted-foreground mb-4">
            {{ t('security.totp.help') }}
          </p>

          <div v-if="totpSuccess" class="text-sm text-green-600 dark:text-green-400 mb-4">
            {{ totpSuccess }}
          </div>

          <!-- Setup flow -->
          <div v-if="totpSetup">
            <p class="text-sm text-muted-foreground mb-3">
              {{ t('security.totp.scan') }}
            </p>
            <div class="flex justify-center mb-4">
              <img
                :src="totpSetup.qrCodeDataUrl"
                :alt="t('security.totp.qrAlt')"
                class="rounded-lg"
              />
            </div>
            <p class="text-xs text-muted-foreground text-center mb-4 font-mono break-all">
              {{ totpSetup.secret }}
            </p>
            <div class="flex gap-3 mb-2">
              <Input
                v-model="totpCode"
                :placeholder="t('security.totp.codePlaceholder')"
                class="flex-1"
                maxlength="6"
              />
              <Button :loading="totpLoading" @click="confirmTotp">
                {{ t('common.verify') }}
              </Button>
            </div>
            <Button variant="ghost" size="sm" @click="cancelTotpSetup">
              {{ t('common.cancel') }}
            </Button>
            <p v-if="totpError" class="text-sm text-destructive mt-2">
              {{ totpError }}
            </p>
          </div>

          <!-- Enabled state -->
          <div v-else-if="totpEnabled" class="flex gap-3">
            <Button variant="destructive" :loading="totpLoading" @click="disableTotp">
              {{ t('security.totp.disable') }}
            </Button>
          </div>

          <!-- Disabled state -->
          <div v-else>
            <Button @click="initTotpSetup">
              {{ t('security.totp.setUp') }}
            </Button>
            <p v-if="totpError" class="text-sm text-destructive mt-2">
              {{ totpError }}
            </p>
          </div>
        </Card>

        <!-- Passkeys -->
        <Card>
          <h2 class="text-lg font-semibold mb-4">
            {{ t('security.passkeys.title') }}
          </h2>
          <p class="text-sm text-muted-foreground mb-4">
            {{ t('security.passkeys.help') }}
          </p>

          <div v-if="passkeys.length > 0" class="space-y-2 mb-4">
            <div
              v-for="pk in passkeys"
              :key="pk.id"
              class="flex items-center justify-between p-3 rounded-lg border border-border bg-muted/30"
            >
              <div>
                <p class="text-sm font-medium">
                  {{ pk.name }}
                </p>
                <p class="text-xs text-muted-foreground">
                  {{ t('security.passkeys.added', { date: formatDate(pk.createdAt) }) }}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                class="text-destructive hover:text-destructive hover:bg-destructive/10"
                @click="deletePasskey(pk.id)"
              >
                {{ t('common.remove') }}
              </Button>
            </div>
          </div>

          <Button :loading="passkeyLoading" @click="registerPasskey">
            {{ t('security.passkeys.register') }}
          </Button>
          <p
            v-if="passkeyStatus"
            class="text-sm mt-2"
            :class="passkeyRegistered ? 'text-green-600 dark:text-green-400' : 'text-destructive'"
          >
            {{ passkeyStatus }}
          </p>
        </Card>

        <!-- Change Password -->
        <Card>
          <h2 class="text-lg font-semibold mb-4">
            {{ t('security.password.title') }}
          </h2>

          <div v-if="passwordSuccess" class="text-sm text-green-600 dark:text-green-400 mb-4">
            {{ passwordSuccess }}
          </div>

          <form class="space-y-4" @submit.prevent="handleChangePassword">
            <div>
              <label class="text-sm font-medium mb-1.5 block">{{
                t('security.password.current')
              }}</label>
              <Input
                v-model="currentPassword"
                type="password"
                :placeholder="t('security.password.currentPlaceholder')"
                autocomplete="current-password"
              />
            </div>
            <div>
              <label class="text-sm font-medium mb-1.5 block">{{
                t('security.password.new')
              }}</label>
              <Input
                v-model="newPassword"
                type="password"
                :placeholder="t('security.password.newPlaceholder')"
                autocomplete="new-password"
              />
            </div>
            <div>
              <label class="text-sm font-medium mb-1.5 block">{{
                t('security.password.confirm')
              }}</label>
              <Input
                v-model="confirmNewPassword"
                type="password"
                :placeholder="t('security.password.confirmPlaceholder')"
                autocomplete="new-password"
              />
            </div>
            <p v-if="passwordError" class="text-sm text-destructive">
              {{ passwordError }}
            </p>
            <Button :loading="passwordLoading" class="w-full">
              {{ t('security.password.submit') }}
            </Button>
          </form>
        </Card>
      </div>

      <!-- Session manager (second column on large screens) -->
      <div class="lg:max-w-md">
        <Card>
          <h2 class="text-lg font-semibold mb-4">
            {{ t('security.sessions.title') }}
          </h2>
          <p class="text-sm text-muted-foreground mb-4">
            {{ t('security.sessions.help') }}
          </p>

          <p v-if="sessionsError" class="text-sm text-destructive mb-4">
            {{ sessionsError }}
          </p>

          <div v-if="sessionsLoading" class="text-sm text-muted-foreground">
            {{ t('settings.loading') }}
          </div>
          <div v-else-if="sessions.length === 0" class="text-sm text-muted-foreground">
            {{ t('security.sessions.empty') }}
          </div>
          <div v-else class="space-y-3 mb-4">
            <div
              v-for="session in sessions"
              :key="session.id"
              class="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-muted/30"
            >
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium flex items-center gap-2">
                  {{ sessionLabel(session) }}
                  <Badge v-if="session.current" variant="secondary" class="shrink-0">
                    {{ t('security.sessions.current') }}
                  </Badge>
                </p>
                <p class="text-xs text-muted-foreground mt-0.5">
                  {{ formatDate(session.createdAt) }}
                  <span v-if="session.ipAddress"> · {{ session.ipAddress }}</span>
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                class="text-destructive hover:text-destructive hover:bg-destructive/10 shrink-0"
                @click="revokeSession(session)"
              >
                {{ t('common.revoke') }}
              </Button>
            </div>
          </div>

          <Button
            v-if="otherSessionsCount() > 0"
            variant="outline"
            :loading="revokeOthersLoading"
            class="w-full"
            @click="revokeAllOtherSessions"
          >
            {{ t('security.sessions.revokeOthers') }}
          </Button>
        </Card>
      </div>
    </div>
  </div>
</template>
