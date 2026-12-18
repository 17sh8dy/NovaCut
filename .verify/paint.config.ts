import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server for paint.html. Same aliases as the other harnesses, so it runs the shipped components.
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  resolve: {
    alias: {
      '@opencut/core': resolve(__dirname, '../packages/core/src/index.ts'),
      '@opencut/photo': resolve(__dirname, '../packages/photo/src/index.ts'),
      '@opencut/engine': resolve(__dirname, '../packages/engine/src/index.ts'),
      '@opencut/ui': resolve(__dirname, '../packages/ui/src/index.ts'),
    },
  },
  server: { port: 5183, strictPort: true },
});
