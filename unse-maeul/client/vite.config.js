import { defineConfig } from 'vite';

// 로컬 개발: 클라이언트(5173) -> 서버(wrangler dev, 8787) 프록시
export default defineConfig({
  server: {
    proxy: {
      '/api': 'http://localhost:8787',
      '/ws': { target: 'ws://localhost:8787', ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1200 },
});
