<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BuildInfoDto } from '@bunker46/shared-types';
import Button from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import { api } from '@/lib/api';
import { webBuildInfo } from '@/lib/build-info';

const COMMIT_URL = 'https://github.com/bunker46/bunker46/commit/';

const { t } = useI18n();

const loading = ref(true);
const server = ref<BuildInfoDto>({ version: null, commit: null });
const copied = ref(false);
// Browsers only offer the clipboard over HTTPS and on localhost.
const canCopy = !!navigator.clipboard;

onMounted(async () => {
  try {
    server.value = await api.get<BuildInfoDto>('/version');
  } catch {
    // Shown as unknown.
  } finally {
    loading.value = false;
  }
});

const isSame = computed(
  () =>
    server.value.version === webBuildInfo.version && server.value.commit === webBuildInfo.commit,
);

const differs = (a: string | null, b: string | null) => !!a && !!b && a !== b;
/** Something unknown is no reason for a warning. */
const isMismatch = computed(
  () =>
    differs(server.value.version, webBuildInfo.version) ||
    differs(server.value.commit, webBuildInfo.commit),
);

const builds = computed(() =>
  isSame.value
    ? [{ name: '', ...webBuildInfo }]
    : [
        { name: t('settings.about.server'), ...server.value },
        { name: t('settings.about.web'), ...webBuildInfo },
      ],
);

async function copy() {
  const describe = ({ version, commit }: BuildInfoDto) =>
    `${version ?? 'unknown'} (${commit ?? 'unknown commit'})`;
  // In English, because it is meant for a bug report.
  await navigator.clipboard.writeText(
    isSame.value
      ? `Bunker46 ${describe(webBuildInfo)}`
      : `Bunker46 server ${describe(server.value)}, web ${describe(webBuildInfo)}`,
  );
  copied.value = true;
  setTimeout(() => (copied.value = false), 2000);
}
</script>

<template>
  <Card data-testid="about">
    <h2 class="text-lg font-semibold mb-1">
      {{ t('settings.about.title') }}
    </h2>
    <p class="text-sm text-muted-foreground mb-5">
      {{ t('settings.about.help') }}
    </p>

    <p v-if="loading" class="text-sm text-muted-foreground">
      {{ t('settings.loading') }}
    </p>
    <div v-else class="space-y-5">
      <p v-if="isMismatch" role="alert" class="text-sm text-destructive">
        {{ t('settings.about.mismatch') }}
      </p>

      <div v-for="build in builds" :key="build.name">
        <h3 v-if="build.name" class="text-sm font-medium mb-2">
          {{ build.name }}
        </h3>
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          <dt class="text-muted-foreground">
            {{ t('settings.about.version') }}
          </dt>
          <dd class="font-mono">
            {{ build.version ?? t('settings.about.unknown') }}
          </dd>
          <dt class="text-muted-foreground">
            {{ t('settings.about.commit') }}
          </dt>
          <dd class="font-mono">
            <a
              v-if="build.commit"
              :href="`${COMMIT_URL}${build.commit}`"
              :title="build.commit"
              target="_blank"
              rel="noopener noreferrer"
              class="text-primary hover:underline"
              >{{ build.commit.slice(0, 7) }}</a
            >
            <template v-else>
              {{ t('settings.about.unknown') }}
            </template>
          </dd>
        </dl>
      </div>

      <Button v-if="canCopy" variant="outline" size="sm" @click="copy">
        {{ copied ? t('settings.about.copied') : t('settings.about.copy') }}
      </Button>
    </div>
  </Card>
</template>
