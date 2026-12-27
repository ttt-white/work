import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

// Use the runtime shipped with exactly the Go toolchain that built this client.
// Neither generated resource lives in the desktop app's public directory.
function goClient(): Plugin {
  const id = 'virtual:work-mobile-wasm';
  return {
    name: 'work-mobile-wasm',
    resolveId(source) {
      return source === id ? '\0' + id : null;
    },
    load(source) {
      if (source !== '\0' + id) return null;
      const go = execFileSync('go', ['env', 'GOROOT'], { cwd: root, encoding: 'utf8' }).trim();
      const temp = mkdtempSync(join(tmpdir(), 'work-wasm-'));
      try {
        const dest = join(temp, 'work.wasm');
        // Mobile imports encoding/json's v1 API only. Compile the original
        // implementation on our pinned Go toolchain, and leave desktop v2 alone.
        const optimize = process.env['WORK_WASM_FAST'] !== '1';
        execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', dest, './cmd/work-mobile-wasm'], {
          cwd: root,
          env: {
            ...process.env,
            GOOS: 'js',
            GOARCH: 'wasm',
            CGO_ENABLED: '0',
            ...(optimize ? { GOEXPERIMENT: 'nojsonv2' } : {}),
          },
        });
        const optimized = join(temp, 'optimized.wasm');
        if (optimize) {
          // Run the locked binaryen CLI in a separate process. Never include
          // the optimizer, the unoptimized module or a decoder in the site.
          const wasmOpt = createRequire(import.meta.url).resolve('binaryen/bin/wasm-opt');
          execFileSync(
            process.execPath,
            [
              wasmOpt,
              dest,
              '-Oz',
              '--enable-bulk-memory',
              '--enable-mutable-globals',
              '--enable-nontrapping-float-to-int',
              '--enable-sign-ext',
              '-o',
              optimized,
            ],
            { cwd: root },
          );
        }
        const binary = readFileSync(optimize ? optimized : dest);
        const asset = this.emitFile({ type: 'asset', name: 'work.wasm', source: binary });
        const runtime = readFileSync(join(go, 'lib/wasm/wasm_exec.js'), 'utf8');
        return `${runtime}\nexport const wasmBytes = ${binary.byteLength};\nexport default import.meta.ROLLUP_FILE_URL_${asset};`;
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  root: join(root, 'src/chat/mobile'),
  publicDir: false,
  envDir: false,
  base: '/mobile/',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'work-mobile-shell',
      transformIndexHtml(html, ctx) {
        if (!ctx.bundle) return html;
        const shell = Object.values(ctx.bundle).find(
          (item) => item.type === 'chunk' && item.facadeModuleId?.endsWith('/mobile/main.tsx'),
        );
        if (!shell) return html;
        return [
          {
            tag: 'link',
            attrs: { rel: 'modulepreload', crossorigin: '', href: '/mobile/' + shell.fileName },
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  ],
  worker: { format: 'es', plugins: () => [goClient()] },
  build: { outDir: join(root, 'build/mobile/site'), emptyOutDir: true, target: 'es2022' },
});
