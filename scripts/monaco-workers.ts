import { createRequire } from 'node:module';
import { basename } from 'node:path';
import type { Plugin } from 'vite';

// Vite's individual ?worker builds each bundle an entire copy of Monaco's
// editor worker. Make them independent module entries in one graph so the
// common implementation is stored once. Keep Vite's HMR worker path in dev.
export function monacoWorkers(): Plugin {
  const prefix = '\0work:monaco:';
  const resolve = createRequire(import.meta.url).resolve;
  return {
    name: 'work-monaco-workers',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const manager = /\/monaco-editor\/esm\/vs\/language\/(typescript|json|html|css)\/workerManager\.js$/.exec(id.replaceAll('\\', '/'));
      if (!manager) return;
      // Monaco 0.55 also constructs a fallback worker in each language mode.
      // Point it at exactly the same entry as MonacoEnvironment.getWorker.
      const pattern = /new Worker\(new URL\(['"]([\w]+\.worker)\.js['"],\s*import\.meta\.url\),\s*\{\s*type:\s*['"]module['"]\s*\}\)/;
      const worker = pattern.exec(code)?.[1];
      if (!worker) return;
      const source = 'monaco-editor/esm/vs/language/' + manager[1] + '/' + worker + '?worker';
      return 'import MonacoWorker from ' + JSON.stringify(source) + ';\n' + code.replace(pattern, 'new MonacoWorker()');
    },
    resolveId(source) {
      if (!source.startsWith('monaco-editor/esm/vs/') || !source.endsWith('.worker?worker')) return;
      return prefix + resolve(source.slice(0, -'?worker'.length) + '.js');
    },
    load(key) {
      if (!key.startsWith(prefix)) return;
      const id = key.slice(prefix.length);
      const ref = this.emitFile({ type: 'chunk', id, name: basename(id, '.js'), preserveSignature: false });
      return 'export default function WorkerFactory(options) { return new Worker(import.meta.ROLLUP_FILE_URL_' + ref + ', {...options, type:"module"}); }';
    },
  };
}
