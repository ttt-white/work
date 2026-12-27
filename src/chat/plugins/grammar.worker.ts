import { INITIAL, Registry, type IGrammar, type IRawGrammar } from 'vscode-textmate';
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma';
import wasmURL from 'vscode-oniguruma/release/onig.wasm?url';
import { tokenIndex } from './tokens';

let grammar: Promise<IGrammar | null>;
const cancelled = new Set<number>();
const running = new Set<number>();
async function prepare(scope: string, grammars: IRawGrammar[]) {
  const data = await fetch(wasmURL);
  if (!data.ok) throw new Error('无法读取正则引擎');
  await loadWASM(await data.arrayBuffer());
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner, createOnigString }),
    loadGrammar: async (name) => grammars.find((g) => g.scopeName === name) ?? null,
  });
  return registry.loadGrammar(scope);
}
async function tokenize(id: number, text: string) {
  running.add(id);
  try {
    const engine = await grammar;
    if (!engine) throw new Error('语法加载失败');
    let state = INITIAL,
      prevLine = 0,
      prevStart = 0,
      last = performance.now();
    const output: number[] = [];
    const lines = text.split(/\r\n|\n|\r/);
    for (const [line, value] of lines.entries()) {
      if (cancelled.has(id)) return;
      if (value.length > 20000) break;
      const result = engine.tokenizeLine(value, state, 100);
      if (result.stoppedEarly) break;
      state = result.ruleStack;
      for (const token of result.tokens) {
        const start = token.startIndex,
          length = Math.min(value.length, token.endIndex) - start;
        if (length <= 0 || start < 0) continue;
        const index = tokenIndex(token.scopes);
        if (index < 0) continue;
        output.push(line - prevLine, line === prevLine ? start - prevStart : start, length, index, 0);
        prevLine = line;
        prevStart = start;
      }
      if (performance.now() - last > 80) {
        postMessage({ id, progress: true });
        await new Promise((resolve) => setTimeout(resolve, 0));
        last = performance.now();
      }
    }
    const data = Uint32Array.from(output);
    postMessage({ id, data }, { transfer: [data.buffer] });
  } finally {
    running.delete(id);
    cancelled.delete(id);
  }
}
type GrammarRequest = { scope: string; grammars: IRawGrammar[] } | { id: number; text: string } | { id: number; cancel: true };
self.onmessage = ({ data: msg }: MessageEvent<GrammarRequest>) => {
  if ('cancel' in msg) {
    if (running.has(msg.id)) cancelled.add(msg.id);
    return;
  }
  if ('grammars' in msg) {
    grammar = prepare(msg.scope, msg.grammars);
    void grammar.then(() => postMessage({ ready: true })).catch(() => postMessage({ failed: true }));
    return;
  }
  void tokenize(msg.id, msg.text).catch(() => postMessage({ id: msg.id, failed: true }));
};
