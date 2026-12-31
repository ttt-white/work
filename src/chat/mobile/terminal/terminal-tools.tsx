import type { Terminal } from '@xterm/xterm';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useState, type RefObject } from 'react';
import { Sheet } from '../shared/ui';

type Hit = { line: number; text: string; index: number; length: number };
function findOutput(term: Terminal, query: string) {
  const matches: Hit[] = [];
  if (!query) return matches;
  const buffer = term.buffer.active;
  const needle = query.toLowerCase();
  for (let i = buffer.length - 1; i >= 0 && matches.length < 100;) {
    const end = i;
    while (i > 0 && buffer.getLine(i)?.isWrapped) i--;
    let text = '';
    for (let n = i; n <= end; n++) text += buffer.getLine(n)?.translateToString(n === end) ?? '';
    const index = text.toLowerCase().indexOf(needle);
    if (index >= 0) matches.push({ line: i, text, index, length: query.length });
    i--;
  }
  return matches;
}
export type TerminalPrefs = { font: number; commands: string[] };
type Props = {
  terminal: RefObject<Terminal | null>;
  close: () => void;
  prefs: TerminalPrefs;
  save: (value: TerminalPrefs) => void;
  insert: (s: string) => void;
  disabled: boolean;
};
export function TerminalTools({ terminal, close, prefs, save, insert, disabled }: Props) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>();
  const [command, setCommand] = useState('');
  const { font, commands } = prefs;
  const change = (value: number) => save({ ...prefs, font: value });
  const add = () => {
    const text = command.trim();
    if (!text) return;
    save({ ...prefs, commands: [text, ...commands.filter((c) => c !== text)].slice(0, 16) });
    setCommand('');
  };
  return (
    <Sheet title="终端工具" close={close}>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (terminal.current) setHits(findOutput(terminal.current, query));
        }}
      >
        <input
          className="field flex-1"
          type="search"
          value={query}
          aria-label="搜索终端输出"
          placeholder="搜索已接收的输出"
          onChange={(e) => {
            setQuery(e.target.value);
            setHits(undefined);
          }}
        />
        <button className="quiet" disabled={!query}>
          查找
        </button>
      </form>
      {hits && (
        <div className="grouped mt-2 max-h-[30dvh] overflow-auto">
          {hits.length ? (
            hits.map((hit) => (
              <button
                key={hit.line}
                className="row"
                onClick={() => {
                  terminal.current?.scrollToLine(Math.max(0, hit.line - 2));
                  close();
                }}
              >
                <span className="mono line-clamp-3 flex-1">
                  {hit.text.slice(Math.max(0, hit.index - 32), hit.index)}
                  <mark>{hit.text.slice(hit.index, hit.index + hit.length)}</mark>
                  {hit.text.slice(hit.index + hit.length, hit.index + hit.length + 40)}
                </span>
                <ChevronRight size={14} />
              </button>
            ))
          ) : (
            <p className="hint p-2">未找到匹配输出</p>
          )}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between">
        <span className="text-sm font-medium">字体大小 · {font} px</span>
        <div className="flex gap-1">
          <button className="icon bg-panel" aria-label="缩小终端字体" onClick={() => change(font - 1)} disabled={font <= 10}>
            A−
          </button>
          <button className="icon bg-panel" aria-label="放大终端字体" disabled={font >= 30} onClick={() => change(font + 1)}>
            A+
          </button>
        </div>
      </div>
      <h3 className="section">快捷命令</h3>
      <p className="hint mb-2 text-xs">仅本次打开项目期间保留。点选后填入输入框，核对后再执行。</p>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          className="field flex-1 font-mono"
          aria-label="自定义快捷命令"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          maxLength={1024}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="例如 git status"
        />
        <button className="quiet" disabled={!command.trim() || commands.length >= 16}>
          <Plus size={15} />
          添加
        </button>
      </form>
      <ul className="mt-2 divide-y">
        {commands.map((c) => (
          <li className="flex items-center" key={c}>
            <button className="mono min-h-11 min-w-0 flex-1 text-left" disabled={disabled} onClick={() => insert(c)}>
              {c}
            </button>
            <button
              className="icon text-bad"
              aria-label={'移除快捷命令 ' + c}
              onClick={() => save({ ...prefs, commands: commands.filter((v) => v !== c) })}
            >
              <Trash2 size={15} />
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
