import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = { target: 'http://localhost:3002', changeOrigin: false };

export default defineConfig({
  root: fileURLToPath(new URL('./src/client', import.meta.url)),
  base: '/quest/',
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL('./dist/client', import.meta.url)),
    emptyOutDir: true,
  },
  server: {
    // The server strips /quest itself, so both forms can go straight through.
    proxy: { '/api': api, '/quest/api': api, '/quest/ws': { target: 'ws://localhost:3002', ws: true } },
  },
});
