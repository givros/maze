import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.GITHUB_PAGES_BASE ?? '/',
  server: {
    host: '127.0.0.1',
    port: 52741,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 52742,
    strictPort: true,
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
});
