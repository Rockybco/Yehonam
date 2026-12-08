import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const adminRoot = dirname(fileURLToPath(import.meta.url));

// Build output is intentionally isolated from the storefront. Vercel serves
// /admin/dist/assets/* directly and falls back to /admin/dist/index.html for
// client-side admin routes.
export default defineConfig({
  root: adminRoot,
  base: '/admin/dist/',
  plugins: [react()],
  build: {
    outDir: resolve(adminRoot, 'dist'),
    emptyOutDir: true,
  },
  server: {
    fs: {
      allow: [adminRoot],
    },
    // Run `npm run dev` (Vercel dev, port 3000) alongside `npm run dev:admin`.
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
