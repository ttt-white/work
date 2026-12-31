import { monacoWorkers } from './scripts/build/monaco-workers.ts';
import { highlightRegistry } from './scripts/build/highlight-registry.ts';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, normalizePath, type Plugin } from 'vite';

const buildDir = normalizePath(fileURLToPath(new URL('./build', import.meta.url)));

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), highlightRegistry(), monacoWorkers()],
    worker: {
      format: 'es' as const,
      plugins: () => [
        highlightRegistry(),
        {
          // The fallback imports the same local module in older WebViews.
          name: 'work-worker-exports',
          options(input) {
            return String(input.input).includes('highlight.worker') ? { ...input, preserveEntrySignatures: 'strict' } : input;
          },
        } satisfies Plugin,
      ],
    },
    build: {
      manifest: process.env.WORK_EMBED_FRONTEND !== '1',
      // Keep agent and plugin artwork local, but load only the logos actually displayed.
      assetsInlineLimit: (path) => (/[\\/]src[\\/]chat[\\/]icons[\\/]/.test(path) ? false : undefined),
    },
    // A second Vite server can inherit production React from preview(). Keep lazy
    // imports on the same React instance as the running desktop renderer.
    cacheDir: process.env.NODE_ENV === 'production' ? 'node_modules/.vite/production' : 'node_modules/.vite/development',
    // Only the desktop entry belongs to this dev server. The watcher ignores
    // build/, but Vite's dependency scan can still find nested test apps there.
    optimizeDeps: { entries: ['index.html'] },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@/mygo': fileURLToPath(new URL('./src/chat/service.ts', import.meta.url)),
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      host: true,
      // The app loads this address during `mygo dev` (devUrl in mygo.config.ts).
      port: 9000,
      strictPort: true,
      watch: {
        ignored: ['**/.mygo/**', buildDir, buildDir + '/**'],
      },
    },
  };
});
