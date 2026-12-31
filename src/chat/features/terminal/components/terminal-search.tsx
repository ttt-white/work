import { SearchAddon, type ISearchResultChangeEvent } from '@xterm/addon-search';
import type { Terminal } from '@xterm/xterm';
import { CaseSensitive, ChevronDown, ChevronUp, Regex, X } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';

// xterm requires literal colors to paint search decorations in the terminal buffer.
const lightMatches = {
  matchBackground: '#fff1a8',
  matchBorder: '#b88c16',
  matchOverviewRuler: '#a16b00',
  activeMatchBackground: '#ffc16b',
  activeMatchBorder: '#9b4708',
  activeMatchColorOverviewRuler: '#b45309',
};
const darkMatches = {
  matchBackground: '#5c4a00',
  matchBorder: '#a38a25',
  matchOverviewRuler: '#ffcc00',
  activeMatchBackground: '#783606',
  activeMatchBorder: '#ffcf6b',
  activeMatchColorOverviewRuler: '#ff9900',
};

export function TerminalSearch({ terminal, dark, close }: { terminal: Terminal; dark: boolean; close: () => void }) {
  const decorations = dark ? darkMatches : lightMatches;
  const input = useRef<HTMLInputElement>(null);
  const addon = useRef<SearchAddon | null>(null);
  const [query, setQuery] = useState(() => {
    const selection = terminal.getSelection();
    return selection.length <= 256 && !/[\r\n]/.test(selection) ? selection : '';
  });
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [result, setResult] = useState<ISearchResultChangeEvent>();
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const search = new SearchAddon();
    terminal.loadAddon(search);
    addon.current = search;
    const subscription = search.onDidChangeResults(setResult);
    input.current?.focus();
    input.current?.select();
    return () => {
      subscription.dispose();
      search.dispose();
      addon.current = null;
    };
  }, [terminal]);
  const find = useCallback(
    (direction: 'next' | 'previous' | 'update') => {
      const search = addon.current;
      if (!search) return;
      const options = { caseSensitive, regex, decorations, incremental: direction === 'update' };
      try {
        if (direction === 'update') search.clearDecorations();
        const found = direction === 'previous' ? search.findPrevious(query, options) : search.findNext(query, options);
        if (!found) setResult(undefined);
        setError('');
      } catch (cause) {
        search.clearDecorations();
        terminal.clearSelection();
        setResult(undefined);
        setError(regex && cause instanceof SyntaxError ? '正则表达式无效' : '无法查找');
      }
    },
    [query, caseSensitive, regex, decorations, terminal],
  );
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => find('update'));
    return () => cancelAnimationFrame(frame);
  }, [find, terminal]);
  const count = result?.resultCount ?? 0;
  const current = result && result.resultIndex >= 0 ? result.resultIndex + 1 : '–';
  const status = !query ? '' : error || (count ? current + '/' + count : '无匹配');
  return (
    <div
      role="search"
      aria-label="终端查找"
      data-terminal-search=""
      className="bg-background text-foreground @container min-w-0 shrink-0 border-b border-(--work-divider) px-2 py-1"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        const refocus = shortcutAction(event.nativeEvent, undefined, true) === 'find';
        const navigate = event.key === 'Enter' && event.target === input.current;
        if (event.key !== 'Escape' && !navigate && !refocus) return;
        event.preventDefault();
        event.stopPropagation();
        if (refocus) {
          input.current?.focus();
          input.current?.select();
        } else if (navigate) find(event.shiftKey ? 'previous' : 'next');
        else close();
      }}
    >
      <div className="ml-auto grid max-w-lg grid-cols-1 items-center gap-1 @[22rem]:grid-cols-[minmax(0,1fr)_auto]">
        <div className="work-search gap-1 pr-0.5">
          <Input
            surface="embedded"
            className="text-foreground min-w-0 flex-1 text-[13px] md:text-[13px]"
            ref={input}
            aria-label="在终端中查找"
            placeholder="在终端中查找"
            value={query}
            maxLength={512}
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="区分大小写"
            aria-pressed={caseSensitive}
            className="aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            onClick={() => setCaseSensitive(!caseSensitive)}
          >
            <CaseSensitive />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="使用正则表达式"
            aria-pressed={regex}
            className="aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            onClick={() => setRegex(!regex)}
          >
            <Regex />
          </Button>
        </div>
        <div className="flex min-w-0 items-center gap-1 @[22rem]:w-48">
          <span role="status" className="text-muted-foreground min-w-0 flex-1 truncate text-xs tabular-nums">
            {status}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="上一个匹配项"
            tooltip="上一个匹配项 (Shift+Enter)"
            disabled={!count || !!error}
            onClick={() => find('previous')}
          >
            <ChevronUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="下一个匹配项"
            tooltip="下一个匹配项 (Enter)"
            disabled={!count || !!error}
            onClick={() => find('next')}
          >
            <ChevronDown />
          </Button>
          <span className="bg-border mx-0.5 h-4 w-px shrink-0" />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="关闭终端查找"
            tooltip="关闭终端查找 (Esc)"
            onClick={close}
          >
            <X />
          </Button>
        </div>
      </div>
    </div>
  );
}
