import type * as Monaco from 'monaco-editor';
import { useLayoutEffect } from 'react';
import { PluginService } from '../../../mygo';
import { usePluginAppearance } from './appearance';
import { getPlugins, subscribePlugins } from '../client';
import { contributions, versionKey, type Extension } from '../model';
import { matchSyntax, tokenName, tokenTypes } from './tokens';
import GrammarWorker from './grammar.worker?worker';

type Code = typeof Monaco;
export const syntaxOptions: Monaco.editor.IGlobalEditorOptions = { 'semanticHighlighting.enabled': true };
export function useEditorTheme(monaco: Code, theme: 'light' | 'dark') {
  const { font, theme: palette } = usePluginAppearance();
  useLayoutEffect(() => {
    const base = theme === 'dark' ? 'vs-dark' : 'vs';
    if (!palette) {
      monaco.editor.setTheme(base);
      return;
    }
    const colors: Record<string, string> = {};
    const bg = palette.tokens['--editor-surface'] ?? palette.tokens['--background'],
      fg = palette.tokens['--foreground'];
    if (bg) colors['editor.background'] = bg;
    if (fg) colors['editor.foreground'] = fg;
    const rules: Monaco.editor.ITokenThemeRule[] = [];
    for (const { scope, settings } of palette.tokenColors ?? []) {
      if (!settings?.foreground || !/^#[\da-f]{6}$/i.test(settings.foreground)) continue;
      for (const s of Array.isArray(scope) ? scope : [scope]) {
        if (typeof s !== 'string') continue;
        const token = tokenName(s);
        if (token) rules.push({ token, foreground: settings.foreground.slice(1) });
      }
    }
    monaco.editor.defineTheme('work-plugin', { base, inherit: true, rules, colors });
    monaco.editor.setTheme('work-plugin');
  }, [monaco, theme, palette]);
  return font;
}

type SyntaxPayload = { grammar: unknown; configuration: Record<string, unknown> | null };
function safeConfig(config: SyntaxPayload['configuration']): Monaco.languages.LanguageConfiguration {
  const out: Monaco.languages.LanguageConfiguration = {};
  const short = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 32;
  const pair = (p: unknown): p is [string, string] => Array.isArray(p) && p.length === 2 && p.every(short);
  const comments = config?.['comments'] as Record<string, unknown> | undefined;
  if (comments) {
    out.comments = {};
    if (short(comments['lineComment'])) out.comments.lineComment = comments['lineComment'];
    if (pair(comments['blockComment'])) out.comments.blockComment = comments['blockComment'];
  }
  if (Array.isArray(config?.['brackets'])) out.brackets = config['brackets'].slice(0, 64).filter(pair);
  for (const key of ['autoClosingPairs', 'surroundingPairs'] as const) {
    const pairs = config?.[key];
    if (!Array.isArray(pairs)) continue;
    out[key] = pairs
      .slice(0, 64)
      .flatMap((p) =>
        pair(p)
          ? [{ open: p[0], close: p[1] }]
          : short(p?.open) && short(p?.close)
            ? [{ open: p.open as string, close: p.close as string }]
            : [],
      );
  }
  return out;
}
function syntaxEngine(monaco: Code, language: string, ext: Extension, related: Extension[]) {
  const { manifest: m, item } = ext;
  const ctrl = new AbortController();
  const regs: Monaco.IDisposable[] = [];
  let worker: Worker | undefined,
    loaded: Promise<boolean> | undefined,
    ready = false,
    counter = 0,
    watchdog = 0;
  const pending = new Map<number, { finish: (value: Uint32Array | null) => void; start: number }>();
  function stop() {
    ctrl.abort();
    clearTimeout(watchdog);
    worker?.terminate();
    worker = undefined;
    for (const entry of pending.values()) entry.finish(null);
    for (const reg of regs.splice(0)) reg.dispose();
  }
  function guard() {
    clearTimeout(watchdog);
    if (!ready || pending.size) watchdog = window.setTimeout(fail, ready ? 2500 : 20000);
  }
  function fail() {
    if (!ctrl.signal.aborted) console.warn('已停用异常或超时的插件语法', m.key, item.id);
    stop();
  }
  async function load() {
    const entries = [item, ...related.map((ext) => ext.item)];
    const payloads: SyntaxPayload[] = [];
    for (const entry of entries) {
      const raw = await PluginService.asset.with({ signal: ctrl.signal })(m.key, m.hash, 'syntaxes', entry.id);
      if (ctrl.signal.aborted) return false;
      payloads.push(JSON.parse(raw) as SyntaxPayload);
    }
    regs.push(monaco.languages.setLanguageConfiguration(language, safeConfig(payloads[0]!.configuration)));
    worker = new GrammarWorker();
    worker.onmessage = ({ data: msg }) => {
      if (msg.failed) {
        fail();
        return;
      }
      if (msg.ready) ready = true;
      const job = pending.get(msg.id);
      if (job && performance.now() - job.start > 30000) {
        fail();
        return;
      }
      if (job && !msg.progress) job.finish(msg.data instanceof Uint32Array ? msg.data : null);
      guard();
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({ scope: item.scopeName, grammars: payloads.map((p) => p.grammar) });
    guard();
    return true;
  }
  regs.push(
    monaco.languages.registerDocumentSemanticTokensProvider(language, {
      getLegend: () => ({ tokenTypes, tokenModifiers: [] }),
      releaseDocumentSemanticTokens: () => {},
      async provideDocumentSemanticTokens(model, _last, cancel) {
        const cancelled = () => model.isDisposed() || cancel.isCancellationRequested || ctrl.signal.aborted;
        if (cancelled() || model.getValueLength() > 500000 || model.getLineCount() > 20000) return null;
        const version = model.getVersionId();
        if (
          !(await (loaded ??= load().catch(() => {
            fail();
            return false;
          }))) ||
          !worker ||
          cancelled() ||
          version !== model.getVersionId()
        )
          return null;
        const id = ++counter;
        return new Promise<Monaco.languages.SemanticTokens | null>((resolve) => {
          const off = cancel.onCancellationRequested(() => {
            worker?.postMessage({ id, cancel: true });
            pending.get(id)?.finish(null);
          });
          pending.set(id, {
            start: performance.now(),
            finish(data) {
              off.dispose();
              pending.delete(id);
              resolve(
                data && !model.isDisposed() && version === model.getVersionId() && !cancel.isCancellationRequested
                  ? { data }
                  : null,
              );
            },
          });
          worker?.postMessage({ id, text: model.getValue() });
          guard();
        });
      },
    }),
  );
  return stop;
}

// Monaco language registrations are permanent. Reuse a bounded pool, and
// release the provider, Worker and per-model language on the last close.
export function bindPluginLanguages(monaco: Code) {
  const slots = new Map<string, { language: string; count: number; dispose: () => void }>();
  const assigned = new Map<Monaco.editor.ITextModel, { original: string; key: string }>();
  let registered = 0;
  function release(model: Monaco.editor.ITextModel) {
    const previous = assigned.get(model);
    if (!previous) return;
    assigned.delete(model);
    const slot = slots.get(previous.key)!;
    if (!model.isDisposed() && model.getLanguageId() === slot.language) monaco.editor.setModelLanguage(model, previous.original);
    if (--slot.count === 0) {
      slot.dispose();
      slots.delete(previous.key);
    }
  }
  function bind(model: Monaco.editor.ITextModel) {
    if (!['workspace', 'committed', 'commit-original', 'commit-modified'].includes(model.uri.scheme) || model.isDisposed())
      return;
    const syntaxes = contributions(getPlugins(), 'syntaxes');
    const best = syntaxes
      .map((ext) => ({ ext, rank: matchSyntax(model.uri.path, ext.item) }))
      .filter((r) => r.rank)
      .sort((a, b) => b.rank - a.rank)[0]?.ext;
    const related = best ? syntaxes.filter((ext) => ext.manifest === best.manifest && ext !== best) : [];
    const key = best ? [versionKey(best.manifest), best.item.id, ...related.map(({ item }) => item.id)].join('/') : '';
    if (assigned.get(model)?.key === key) return;
    release(model);
    if (!best) return;
    let slot = slots.get(key);
    if (!slot) {
      const used = new Set([...slots.values()].map((s) => s.language));
      let index = 0;
      while (used.has('work-syntax-' + index)) index++;
      if (index >= 32) return;
      const language = 'work-syntax-' + index;
      if (index === registered) {
        monaco.languages.register({ id: language });
        registered++;
      }
      slot = { language, count: 0, dispose: syntaxEngine(monaco, language, best, related) };
      slots.set(key, slot);
    }
    const original = model.getLanguageId();
    assigned.set(model, { key, original: original.startsWith('work-syntax-') ? 'plaintext' : original });
    slot.count++;
    monaco.editor.setModelLanguage(model, slot.language);
  }
  const sync = () => monaco.editor.getModels().forEach(bind);
  const unsub = subscribePlugins(sync);
  const created = monaco.editor.onDidCreateModel((model) => queueMicrotask(() => bind(model)));
  const disposed = monaco.editor.onWillDisposeModel(release);
  sync();
  return () => {
    unsub();
    created.dispose();
    disposed.dispose();
    for (const model of assigned.keys()) release(model);
  };
}
