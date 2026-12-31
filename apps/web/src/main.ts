import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router/index.js';
import { useAuthStore } from './stores/auth.js';
import { useUiStore } from './stores/ui.js';
import { useSettingsStore } from './stores/settings.js';
import { applyLanguage, detectLanguage, i18n } from './i18n/index.js';
import './assets/main.css';

async function bootstrap() {
  const auth = useAuthStore();
  const ui = useUiStore();
  const settings = useSettingsStore();

  await Promise.all([auth.restore(), ui.restore(), settings.restore()]);

  if (auth.isAuthenticated && auth.accessToken) {
    await settings.load(auth.accessToken);
  }

  await applyLanguage(ui.language ?? detectLanguage());

  const app = createApp(App);
  app.use(i18n);
  app.use(router);
  app.mount('#app');
}

bootstrap();
