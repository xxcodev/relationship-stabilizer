import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(__dirname, 'web'),
  base: '/',
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, 'src/public'),
    emptyOutDir: true,
    assetsDir: 'assets',
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, 'web/index.html'),
        login: path.resolve(__dirname, 'web/login.html'),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:9400',
      '/login-desktop': { target: 'http://127.0.0.1:9400', ws: true },
      '/assets/dsh-pet': 'http://127.0.0.1:9400',
      '/healthz': 'http://127.0.0.1:9400',
    },
  },
});
