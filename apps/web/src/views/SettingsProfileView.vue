<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '@/stores/auth';
import { api } from '@/lib/api';
import { useFormatting } from '@/composables/useFormatting';
import Card from '@/components/ui/Card.vue';
import type { UserProfileDto } from '@bunker46/shared-types';

const { t } = useI18n();

const auth = useAuthStore();
const profile = ref<UserProfileDto | null>(null);
const { formatDate } = useFormatting();

onMounted(async () => {
  try {
    profile.value = await api.get<UserProfileDto>('/users/me');
    auth.setUser(profile.value);
  } catch {
    // empty
  }
});
</script>

<template>
  <div>
    <h1 class="text-2xl font-bold mb-6">
      {{ t('profile.title') }}
    </h1>

    <Card v-if="profile" class="max-w-lg">
      <div class="space-y-4">
        <div>
          <label class="text-sm font-medium text-muted-foreground">{{
            t('common.username')
          }}</label>
          <p class="text-lg font-medium">
            {{ profile.username }}
          </p>
        </div>
        <div>
          <label class="text-sm font-medium text-muted-foreground">{{ t('profile.totp') }}</label>
          <p>{{ t(profile.totpEnabled ? 'common.enabled' : 'common.disabled') }}</p>
        </div>
        <div>
          <label class="text-sm font-medium text-muted-foreground">{{
            t('profile.passkeys')
          }}</label>
          <p>{{ t('profile.passkeysRegistered', profile.passkeysCount) }}</p>
        </div>
        <div>
          <label class="text-sm font-medium text-muted-foreground">{{
            t('profile.memberSince')
          }}</label>
          <p>{{ formatDate(profile.createdAt) }}</p>
        </div>
      </div>
    </Card>
  </div>
</template>
