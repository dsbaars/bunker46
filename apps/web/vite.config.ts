import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import vueI18n from '@intlify/unplugin-vue-i18n/vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';
import { buildInfo } from '../../scripts/build-info.mjs';

export default defineConfig({
  define: { __BUILD_INFO__: JSON.stringify(buildInfo()) },
  plugins: [
    vue(),
    // Compiles the texts, so that the app can do without the message compiler.
    vueI18n({
      include: resolve(import.meta.dirname, 'src/locales/**'),
      dropMessageCompiler: true,
    }),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        // Ensure Authorization (Bearer token) is forwarded so /api/users/me and other auth routes work
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const auth = req.headers['authorization'];
            if (auth) proxyReq.setHeader('Authorization', auth);
          });
        },
      },
    },
  },
  preview: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const auth = req.headers['authorization'];
            if (auth) proxyReq.setHeader('Authorization', auth);
          });
        },
      },
    },
  },
});
