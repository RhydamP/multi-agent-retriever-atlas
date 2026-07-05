import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(process.cwd(), 'src/client'),
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4111',
    },
  },
  build: {
    outDir: path.resolve(process.cwd(), 'dist/client'),
    emptyOutDir: true,
  },
});
