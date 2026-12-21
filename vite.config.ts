import { defineConfig } from 'vite';

export default defineConfig({
  // 깃허브 페이지는 https://<주인>.github.io/Climino/ 아래에서 열린다
  base: process.env.PAGES_BASE ?? '/',
  server: {
    host: '127.0.0.1',
    port: 5188,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4188,
    strictPort: true,
  },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
});
