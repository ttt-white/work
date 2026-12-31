import { memo, useEffect, useMemo, useState } from 'react';
import { Check, Copy, WrapText } from 'lucide-react';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState('');
  useEffect(() => {
    if (!state) return;
    const timer = window.setTimeout(() => setState(''), 2400);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      className="quiet"
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState('已复制');
        } catch {
          setState('请长按选择复制');
        }
      }}
    >
      {state === '已复制' ? <Check size={15} /> : <Copy size={15} />}
      <span aria-live="polite">{state || label}</span>
    </button>
  );
}

// Keep large patches bounded even when the provider returns thousands of
// single-character lines. Copy still uses the entire retained patch.
const pageSize = 160;
const PatchLines = memo(function PatchLines({ text }: { text: string }) {
  const lines = text.replace(/\n$/, '').split('\n');
  return (
    <span className="block [content-visibility:auto]" style={{ containIntrinsicSize: 'auto ' + lines.length * 20 + 'px' }}>
      {lines.map((line, i) => (
        <span
          key={i}
          className={`block min-h-5 px-3 ${line.startsWith('+') ? 'text-good bg-green-500/10' : line.startsWith('-') ? 'text-bad bg-red-500/10' : line.startsWith('@@') ? 'text-accent bg-blue-500/10' : ''}`}
        >
          {line}
        </span>
      ))}
    </span>
  );
});
export const Patch = memo(function Patch({ patch, initialWrap = false }: { patch: string; initialWrap?: boolean }) {
  const [wrap, setWrap] = useState(initialWrap);
  const pages = useMemo(() => {
    // Store offsets only. A 2 MiB Git diff can have a million short lines.
    const result = [0];
    let lines = 0;
    for (let pos = patch.indexOf('\n'); pos !== -1; pos = patch.indexOf('\n', pos + 1)) {
      if (++lines % pageSize === 0 && pos + 1 < patch.length) result.push(pos + 1);
    }
    return result;
  }, [patch]);
  const [start, setFirst] = useState(0);
  const first = Math.min(start, Math.floor((pages.length - 1) / 4) * 4);
  const [limit, setLimit] = useState(1);
  const end = Math.min(pages.length, first + 4);
  useEffect(() => {
    if (first + limit >= end) return;
    const frame = requestAnimationFrame(() => setLimit(limit + 1));
    return () => cancelAnimationFrame(frame);
  }, [limit, first, end]);
  const turn = (next: number, el: HTMLElement) => {
    setFirst(next);
    setLimit(1);
    el.closest('[data-patch]')?.scrollIntoView({ block: 'start' });
  };
  return (
    <div data-patch="">
      <div className="bg-surface sticky left-0 flex flex-wrap justify-between">
        <CopyButton text={patch} label="复制差异" />
        <button className="quiet" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          <WrapText size={15} />
          差异自动换行
        </button>
      </div>
      <pre className={wrap ? 'py-3 wrap-anywhere whitespace-pre-wrap' : 'min-w-max py-3'}>
        {pages.slice(first, first + limit).map((offset, i) => (
          <PatchLines key={first + i} text={patch.slice(offset, pages[first + i + 1])} />
        ))}
      </pre>
      {pages.length > 4 && (
        <div className="sticky left-0 flex items-center justify-between">
          <button className="quiet" disabled={!first} onClick={(e) => turn(first - 4, e.currentTarget)}>
            上一段
          </button>
          <span className="text-sub text-xs">
            {first / 4 + 1} / {Math.ceil(pages.length / 4)}
          </span>
          <button className="quiet" disabled={end === pages.length} onClick={(e) => turn(end, e.currentTarget)}>
            下一段
          </button>
        </div>
      )}
    </div>
  );
});
