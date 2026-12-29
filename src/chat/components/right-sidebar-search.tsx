import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Button } from '@/chat/ui/button';
import { Copy, File as FileIcon, RefreshCw, Search } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { folderIncludePattern, type ExplorerOptions } from '@/chat/lib/workspace-files';
import { useExplorerNames } from '@/chat/lib/use-explorer-names';
import { FileTypeIcon } from './file-type-icon';
import type { WorkspaceTextOptions } from '@/mygo';
import { useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AgentIcon } from '@/chat/components/AgentIcon';
import { ContextMenu, copyTextToClipboard, type ContextMenuState } from '@/chat/components/context-menu';
import { SearchField } from '@/chat/components/search-field';
import {
  activeSearchIndex,
  firstContent,
  namePreviewLimit,
  nameRowHeight,
  nextSearchResultIndex,
  prepareNameResults,
  searchNameRanges,
  textRowOffsets,
  virtualTextIndexes,
  searchResultKey,
  sessionPreviews,
  textSearchRows,
  virtualSearchNameIndexes,
  type SearchRow,
} from '@/chat/lib/search-navigation';
import { useContentSearch, initialTextOptions } from '@/chat/lib/use-content-search';
import { useSearchReveal } from '@/chat/lib/use-search-reveal';
import { useSessionArchive } from '@/chat/lib/use-session-archive';
import { useShell } from '@/chat/store';
import { cn } from '@/lib/class-names';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
const highlight = 'bg-search-match/30 text-foreground rounded-[2px]';

function Highlighted({ value, query }: { value: string; query: string }) {
  const ranges = searchNameRanges(value, query);
  if (!ranges.length) return value;
  let cursor = 0;
  const parts = [];
  for (const { start, end } of ranges) {
    if (end <= cursor) continue;
    if (cursor < start) parts.push(value.slice(cursor, start));
    parts.push(
      <span key={end} className={highlight}>
        {value.slice(Math.max(cursor, start), end)}
      </span>,
    );
    cursor = end;
  }
  return (
    <>
      {parts}
      {value.slice(cursor)}
    </>
  );
}

function RowContent({ row, query, fileOnly, ignored }: { row: SearchRow; query: string; fileOnly: boolean; ignored: boolean }) {
  switch (row.kind) {
    case 'more':
      return <>显示全部 {row.total} 项</>;
    case 'scan':
      return (
        <>
          <Search className="text-muted-foreground size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {fileOnly ? '搜索文件内容' : '搜索正文和会话全文'}“{query}”
          </span>
          <span className="text-muted-foreground text-2xs shrink-0" aria-hidden>
            {mac ? '⌘↵' : 'Ctrl+↵'}
          </span>
        </>
      );
    case 'name':
    case 'file': {
      const slash = row.path.lastIndexOf('/');
      const name = row.path.slice(slash + 1);
      return (
        <>
          <FileTypeIcon path={row.path} className="text-muted-foreground size-3.5 shrink-0" />
          <span ref={titleOnOverflow(row.path)} className={cn('min-w-0 truncate', ignored && 'text-muted-foreground italic')}>
            {row.kind === 'name' ? <Highlighted value={name} query={query} /> : name}
          </span>
          <span className="text-muted-foreground text-2xs min-w-0 flex-1 truncate" ref={titleOnOverflow(row.path)}>
            {slash > 0 ? row.path.slice(0, slash) : ''}
          </span>
          {row.kind === 'file' ? <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">{row.count}</span> : null}
        </>
      );
    }
    case 'line': {
      const { preview, previewStart: start, previewLength: length, line } = row.match;
      return (
        <>
          <span
            className="text-muted-foreground text-2xs shrink-0 text-right tabular-nums"
            style={{ minWidth: `${row.digits}ch` }}
          >
            {line}
          </span>
          <span className="text-muted-foreground min-w-0 truncate whitespace-pre">
            {preview.slice(0, start)}
            <span className={highlight}>{preview.slice(start, start + length)}</span>
            {preview.slice(start + length)}
          </span>
        </>
      );
    }
    case 'session': {
      const match = row.match;
      return (
        <>
          <AgentIcon agent={match.agent === 'claude' || match.agent === 'codex' ? match.agent : 'pi'} size={13} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate" ref={titleOnOverflow(match.title)}>
                {match.title}
              </span>
              {match.message > 0 ? (
                <span className="text-2xs text-muted-foreground shrink-0">第 {match.message} 条消息</span>
              ) : null}
            </span>
            {match.preview ? (
              <span className="text-muted-foreground text-2xs truncate" ref={titleOnOverflow(match.preview)}>
                <Highlighted value={match.preview} query={query} />
              </span>
            ) : null}
          </span>
        </>
      );
    }
  }
}

function Heading({ label, count }: { label: string; count: string | number }) {
  return (
    <div
      role="presentation"
      className="text-muted-foreground text-2xs flex h-6 items-center justify-between gap-2 px-2 font-medium select-none"
    >
      <span>{label}</span>
      <span className="tabular-nums">{count}</span>
    </div>
  );
}

export function RightSearchPanel({ autoFocus }: { autoFocus: boolean }) {
  const {
    shell: { workspace },
  } = useShell();
  // Queries, menus and in-flight opens belong to exactly one project and ref.
  return <WorkspaceSearch key={JSON.stringify([workspace.path, workspace.branch, workspace.detached])} autoFocus={autoFocus} />;
}

export type ExplorerSearchOpen = { seed?: string; folder?: string; text?: boolean; select?: boolean };
export type ExplorerSearchControl = { open: (options?: ExplorerSearchOpen) => void; clear: () => void; refresh: () => void };
type ExplorerSearch = {
  control: React.Ref<ExplorerSearchControl>;
  scope: string;
  root: string;
  options: ExplorerOptions;
  id: string;
  open: boolean;
  close: () => void;
  active: (value: boolean) => void;
  filters: (value: boolean) => void;
  onNameContext: (path: string, x: number, y: number) => void;
  onNameOpen: (path: string, permanent: boolean) => void;
  onNameDrag: (event: React.DragEvent<HTMLButtonElement>, path: string) => void;
};
type SearchDraft = { query: string; options: WorkspaceTextOptions; text: boolean };
const drafts = new Map<string, SearchDraft>();
export function WorkspaceSearch({
  explorer,
  fallbackFiles,
  children,
  autoFocus = true,
}: {
  explorer?: ExplorerSearch;
  fallbackFiles?: () => string[];
  children?: React.ReactNode;
  autoFocus?: boolean;
}) {
  const fileOnly = !!explorer;
  const resultsId = useId();
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const [initial] = useState(() => (explorer ? drafts.get(explorer.scope) : undefined));
  const [query, setQuery] = useState(initial?.query ?? '');
  const [options, setOptions] = useState(initial?.options ?? initialTextOptions);
  const [revision, refreshListing] = useState(0);
  const [disclosure, setDisclosure] = useState(0);
  const requestedFocus = useRef<'select' | 'end' | 'focus' | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const textOptions = useMemo(() => (fileOnly ? { ...options, explorer: true } : options), [options, fileOnly]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [showAll, setShowAll] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const nameList = useRef<HTMLDivElement>(null);
  const textList = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ name: 0, text: 0, height: 0 });
  const reveal = useSearchReveal();
  const { archived } = useSessionArchive();
  const search = useContentSearch(workspace.path, textOptions, !fileOnly, initial?.text ? initial.query.trim() : '');
  const term = query.trim();
  const bytes = new TextEncoder().encode(term).length;
  const busy = shell.workspaceBusy || shell.gitBusy;
  const nameQuery = fileOnly && options.useRegex ? term.replace(/\\([.*+?^${}()|[\]\\])/g, '$1') : term;
  const listing = useExplorerNames(
    workspace,
    explorer?.root ?? '',
    explorer?.options,
    bytes <= 2048 && !busy ? nameQuery : '',
    revision,
  );
  const namesPending = shell.workspaceDetailsBusy || busy || listing.pending;
  const loading = search.filesPending || search.historyPending;
  const canScan = isMyGo() && term.length >= 2 && bytes <= 1024 && !busy;
  const candidates =
    !busy && bytes <= 2048 && nameQuery && !listing.pending ? (listing.paths ?? fallbackFiles ?? workspace.files) : null;
  const matchNames = useMemo(
    () => (candidates ? prepareNameResults(typeof candidates === 'function' ? candidates() : candidates) : null),
    [candidates],
  );
  const { paths: nameHits, total: nameTotal } = useMemo(
    () => matchNames?.(nameQuery, showAll ? Infinity : namePreviewLimit + 1) ?? { paths: [], total: 0 },
    [matchNames, nameQuery, showAll],
  );
  const names = useMemo(() => {
    const rows: SearchRow[] = nameHits.slice(0, showAll ? undefined : namePreviewLimit).map((path) => ({ kind: 'name', path }));
    if (nameTotal > rows.length) rows.push({ kind: 'more', total: nameTotal });
    return rows;
  }, [nameHits, nameTotal, showAll]);
  const text = useMemo(() => textSearchRows(search.files?.matches ?? [], collapsed), [search.files?.matches, collapsed]);
  const previews = useMemo(
    () => (fileOnly ? [] : sessionPreviews(shell.sessionHistory, bytes <= 2048 ? term : '')),
    [shell.sessionHistory, bytes, term, fileOnly],
  );
  const sessionMatches = search.history?.matches ?? previews;
  const sessions = useMemo<SearchRow[]>(
    () => sessionMatches.filter((match) => !archived.has(match.id)).map((match) => ({ kind: 'session', match })),
    [sessionMatches, archived],
  );
  const offer = canScan && (!search.active || (!loading && (search.fileError || search.historyError)));
  const rows = useMemo<SearchRow[]>(
    () => (busy ? [] : [...names, ...(offer ? [{ kind: 'scan' as const }] : []), ...text, ...sessions]),
    [busy, names, offer, text, sessions],
  );
  const activeIndex = useMemo(() => activeSearchIndex(rows, activeKey, namesPending), [rows, activeKey, namesPending]);
  const virtualizeNames = names.length > 100 && !busy;
  const virtualizeText = text.length > 100 && !busy;
  const virtual = virtualizeText || virtualizeNames;
  const textStart = names.length + Number(!!offer);
  const offsets = useMemo(() => textRowOffsets(text), [text]);
  const visibleNames = virtualizeNames ? virtualSearchNameIndexes(names.length, viewport.name, viewport.height, activeIndex) : [];
  const visibleText = virtualizeText ? virtualTextIndexes(offsets, viewport.text, viewport.height, activeIndex - textStart) : [];
  const measureViewport = useCallback(() => {
    const scroll = list.current;
    if (!scroll) return;
    const height = scroll.clientHeight;
    const top = scroll.getBoundingClientRect().top + scroll.clientTop;
    const name = nameList.current ? top - nameList.current.getBoundingClientRect().top : 0;
    const text = textList.current ? top - textList.current.getBoundingClientRect().top : 0;
    setViewport((view) => (view.name === name && view.text === text && view.height === height ? view : { name, text, height }));
  }, []);
  useLayoutEffect(() => {
    const scroll = list.current;
    if (!virtual || !scroll) return;
    measureViewport();
    const observer = new ResizeObserver(measureViewport);
    observer.observe(scroll);
    if (nameList.current) observer.observe(nameList.current);
    if (textList.current) observer.observe(textList.current);
    return () => observer.disconnect();
  }, [measureViewport, virtual, virtualizeNames, virtualizeText, textStart]);
  const truncated =
    search.files?.truncated || search.history?.truncated || (fileOnly ? listing.truncated : workspace.files.length >= 30000);
  const closeMenu = useCallback(() => {
    setMenu(null);
    requestAnimationFrame(() => {
      if (document.hasFocus() && document.activeElement === document.body) inputRef.current?.focus({ preventScroll: true });
    });
  }, []);
  useLayoutEffect(() => {
    if (activeIndex >= 0)
      list.current?.querySelector(`[data-search-result-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, activeKey]);

  const edit = (value: string) => {
    reveal.cancel();
    search.clear();
    setQuery(value);
    setActiveKey(null);
    setShowAll(false);
    setCollapsed(new Set());
    setMenu(null);
    if (list.current) list.current.scrollTop = 0;
  };
  const scope = explorer?.scope;
  const updateActive = explorer?.active,
    updateFilters = explorer?.filters;
  const hasQuery = !!term;
  const filtered = !!(
    options.includePattern.trim() ||
    options.excludePattern.trim() ||
    options.caseSensitive ||
    options.useRegex ||
    options.wholeWord
  );
  useLayoutEffect(() => {
    updateActive?.(hasQuery);
  }, [hasQuery, updateActive]);
  useLayoutEffect(() => {
    updateFilters?.(filtered);
  }, [filtered, updateFilters]);
  useLayoutEffect(() => {
    if (!scope) return;
    drafts.set(scope, { query, options, text: search.active });
    if (drafts.size > 64) drafts.delete(drafts.keys().next().value!);
  }, [scope, query, options, search.active]);
  useLayoutEffect(() => {
    const mode = requestedFocus.current,
      input = inputRef.current;
    if (!explorer?.open || !mode || !input) return;
    input.focus({ preventScroll: true });
    if (mode === 'select') input.select();
    if (mode === 'end') input.setSelectionRange(input.value.length, input.value.length);
    requestedFocus.current = null;
  }, [explorer?.open, focusRequest, query]);
  useImperativeHandle(explorer?.control, () => ({
    open({ seed, folder, select, text } = {}) {
      let value = query;
      if (folder !== undefined) {
        setOptions((old) => ({ ...old, includePattern: folderIncludePattern(folder) }));
        setDisclosure((n) => n + 1);
      }
      if (seed !== undefined) {
        value = text && options.useRegex ? seed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : seed;
        edit(value);
      }
      if (
        text &&
        value.trim() &&
        (seed !== undefined || value.trim().length >= 2) &&
        new TextEncoder().encode(value.trim()).length <= 1024
      ) {
        setActiveKey(firstContent);
        search.start(value.trim());
      }
      requestedFocus.current = select ? 'select' : seed !== undefined ? 'end' : 'focus';
      setFocusRequest((n) => n + 1);
    },
    clear() {
      edit('');
    },
    refresh() {
      if (!term) return;
      refreshListing((n) => n + 1);
      if (search.active) search.start(term);
    },
  }));
  const scan = () => {
    if (!canScan || loading) return;
    reveal.cancel();
    setActiveKey(firstContent);
    search.start(term);
  };
  const open = (row: SearchRow, permanent = true) => {
    if (busy) return;
    reveal.cancel();
    setActiveKey(searchResultKey(row));
    switch (row.kind) {
      case 'more':
        setShowAll(true);
        setActiveKey(`name:${nameHits[namePreviewLimit]}`);
        break;
      case 'scan':
        scan();
        break;
      case 'file': {
        const next = new Set(collapsed);
        if (next.has(row.path)) next.delete(row.path);
        else next.add(row.path);
        setCollapsed(next);
        break;
      }
      case 'name':
        if (explorer) explorer.onNameOpen(row.path, permanent);
        else actions.openFile(row.path);
        break;
      case 'line':
        actions.openFile(row.match.path, undefined, { line: row.match.line, column: row.match.column });
        break;
      case 'session':
        void reveal.reveal(row.match);
        break;
    }
  };
  const context = (row: SearchRow, x: number, y: number) => {
    if (row.kind === 'scan' || row.kind === 'more' || busy) return;
    reveal.cancel();
    setActiveKey(searchResultKey(row));
    if (row.kind === 'name' && explorer) {
      explorer.onNameContext(row.path, x, y);
      return;
    }
    const copy = (label: string, value: string) => ({
      id: label,
      label,
      icon: <Copy />,
      onSelect: () => copyTextToClipboard(value),
    });
    const path = row.kind === 'line' ? row.match.path : row.kind === 'session' ? '' : row.path;
    const items =
      row.kind === 'line'
        ? [copy('复制行路径', `${path}#L${row.match.line}`)]
        : row.kind === 'file'
          ? [copy('复制路径', path)]
          : row.kind === 'session'
            ? [
                { id: 'session', label: '打开会话', onSelect: () => open(row) },
                copy('复制匹配内容', row.match.preview || row.match.title),
              ]
            : [
                { id: 'open', label: '打开文件', icon: <FileIcon />, onSelect: () => open(row) },
                copy('复制相对路径', path),
                copy('复制完整路径', `${workspace.path.replace(/[\\/]+$/, '')}/${path}`),
              ];
    setMenu({ x, y, label: '搜索结果菜单', items });
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        edit('');
        inputRef.current?.focus();
      } else {
        if (explorer) return explorer.close();
        actions.setRightSidebarTab('ai-vault');
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-activity-item-id][aria-selected=true]')?.focus());
      }
      return;
    }
    if (!term || busy) return;
    const row = rows[activeIndex];
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const rect = list.current?.querySelector(`[data-search-result-index="${activeIndex}"]`)?.getBoundingClientRect();
      if (row && rect) {
        event.preventDefault();
        context(row, rect.left + 16, rect.top + rect.height / 2);
      }
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      reveal.cancel();
      const next = rows[nextSearchResultIndex(activeIndex, event.key === 'ArrowUp' ? -1 : 1, rows.length)];
      if (next) setActiveKey(searchResultKey(next));
    } else if (event.key === 'Enter' && !event.altKey) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        if (!event.repeat && !event.shiftKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
          event.stopPropagation();
          scan();
        }
      } else if (row && !event.repeat) open(row);
    }
  };
  const render = (row: SearchRow, index: number) => {
    const active = index === activeIndex;
    return (
      <Button
        variant="plain"
        type="button"
        key={searchResultKey(row)}
        id={`${resultsId}-${index}`}
        data-search-result-index={index}
        data-combined-search-search-text={row.kind === 'scan' ? '' : undefined}
        role="option"
        tabIndex={-1}
        aria-selected={active}
        aria-setsize={virtual ? rows.length : undefined}
        aria-posinset={virtual ? index + 1 : undefined}
        aria-label={
          row.kind === 'line'
            ? '第 ' + row.match.line + ' 行，' + row.match.preview.trim()
            : row.kind === 'file'
              ? `${row.path}，${row.count} 个匹配，${row.collapsed ? '已折叠' : '已展开'}`
              : undefined
        }
        aria-keyshortcuts={row.kind === 'scan' ? (mac ? 'Meta+Enter' : 'Control+Enter') : undefined}
        data-search-result-path={row.kind === 'name' || row.kind === 'file' ? row.path : undefined}
        title={row.kind === 'line' ? row.match.path + ':' + row.match.line : undefined}
        className={cn(
          'flex w-full cursor-default items-center gap-1.5 rounded-sm px-2 text-left text-xs',
          active
            ? 'bg-foreground/10 text-foreground dark:bg-accent dark:text-accent-foreground'
            : 'hover:bg-foreground/5 dark:hover:bg-accent/50',
          row.kind === 'session' ? 'items-start py-1.5' : row.kind === 'line' ? 'h-5 gap-1 pl-7' : 'h-6',
          row.kind === 'file' && 'mt-1',
        )}
        draggable={!!explorer && row.kind === 'name'}
        onDragStart={(event) => {
          if (row.kind === 'name') explorer?.onNameDrag(event, row.path);
        }}
        onMouseDown={(event) => {
          if (event.button === 0 && (!explorer || row.kind !== 'name')) event.preventDefault();
        }}
        onClick={(event) => open(row, event.detail !== 1)}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          context(row, event.clientX, event.clientY);
        }}
      >
        <RowContent
          row={row}
          query={row.kind === 'name' ? nameQuery : term}
          fileOnly={fileOnly}
          ignored={row.kind === 'name' && listing.ignored.has(row.path)}
        />
      </Button>
    );
  };
  const notice = 'text-2xs text-muted-foreground px-2 py-1';
  const errors = [reveal.error, search.fileError, search.historyError, listing.error].filter(Boolean);
  return (
    <div className="orca-search-panel" data-search-panel={fileOnly ? undefined : ''}>
      {!fileOnly ? (
        <div className="app-right-toolbar">
          <span className="app-right-toolbar-title">搜索</span>
          <Button
            variant="plain"
            type="button"
            className="app-right-toolbar-btn"
            tooltip
            aria-label="刷新索引"
            disabled={busy || shell.sessionHistoryBusy || loading}
            onClick={() => {
              reveal.cancel();
              void actions.refreshWorkspace();
              void actions.refreshSessionHistory();
              if (search.active) search.start(term);
              inputRef.current?.focus();
            }}
          >
            <RefreshCw className={cn((busy || shell.sessionHistoryBusy) && 'animate-spin')} />
          </Button>
        </div>
      ) : null}
      {!explorer || explorer.open ? (
        <div id={explorer?.id}>
          <SearchField
            resultsId={resultsId}
            key={disclosure}
            onClose={explorer?.close}
            autoFocus={autoFocus}
            fileOnly={fileOnly}
            inputRef={inputRef}
            query={query}
            options={options}
            loading={loading || listing.pending}
            activeIndex={activeIndex}
            edit={edit}
            changeOptions={(value) => {
              reveal.cancel();
              setOptions(value);
            }}
            onKeyDown={keyDown}
          />
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {explorer ? (
          <div className="h-full" inert={hasQuery}>
            {children}
          </div>
        ) : null}
        {!fileOnly || hasQuery ? (
          <div
            ref={list}
            data-ignore-file-explorer-keys="true"
            className="app-right-content bg-sidebar absolute inset-0 px-1"
            data-right-sidebar-panel-card-body=""
            data-explorer-scroll={fileOnly ? '' : undefined}
            id={resultsId}
            role="listbox"
            aria-label="搜索结果"
            onScroll={virtual ? measureViewport : undefined}
          >
            {!term ? (
              <div className="app-right-empty">
                <Search />
                <span>输入文件名或会话关键词。{isMyGo() ? `按 ${mac ? '⌘' : 'Ctrl+'}Enter 搜索正文和会话全文。` : ''}</span>
              </div>
            ) : busy ? (
              <div className={notice} role="status">
                正在切换工作区…
              </div>
            ) : (
              <>
                {bytes > 1024 ? (
                  <div role="status" className={notice}>
                    {bytes > 2048 ? '搜索词过长。' : '全文搜索词不能超过 1024 字节。'}
                  </div>
                ) : null}
                {names.length ? (
                  <Heading label="文件" count={String(nameTotal) + (fileOnly && listing.truncated ? '+' : '')} />
                ) : null}
                {virtualizeNames ? (
                  <div ref={nameList} className="relative" role="presentation" style={{ height: names.length * nameRowHeight }}>
                    {visibleNames.map((index) => {
                      const row = names[index];
                      return row ? (
                        <div
                          key={searchResultKey(row)}
                          role="presentation"
                          className="absolute inset-x-0 top-0"
                          style={{ transform: `translateY(${index * nameRowHeight}px)`, height: nameRowHeight }}
                        >
                          {render(row, index)}
                        </div>
                      ) : null;
                    })}
                  </div>
                ) : (
                  names.map(render)
                )}
                {offer ? render({ kind: 'scan' }, names.length) : null}
                {search.filesPending ? (
                  <div className={notice} role="status">
                    正在搜索工作区正文…
                  </div>
                ) : null}
                {text.length ? (
                  <Heading
                    label="正文"
                    count={
                      fileOnly && (search.files?.matches.length ?? 0) >= 1000
                        ? '1000+'
                        : `${search.files?.matches.length}${search.files?.truncated ? '+' : ''}`
                    }
                  />
                ) : null}
                {virtualizeText ? (
                  <div
                    ref={textList}
                    data-virtual-text-results=""
                    className="relative"
                    role="presentation"
                    style={{ height: offsets.at(-1) }}
                  >
                    {visibleText.map((index) => {
                      const row = text[index];
                      if (!row) return null;
                      return (
                        <div
                          key={searchResultKey(row)}
                          role="presentation"
                          className="absolute inset-x-0 top-0 flex flex-col"
                          style={{
                            transform: 'translateY(' + offsets[index] + 'px)',
                            height: offsets[index + 1]! - offsets[index]!,
                          }}
                        >
                          {render(row, textStart + index)}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  text.map((row, index) => render(row, textStart + index))
                )}
                {search.historyPending ? (
                  <div className={notice} role="status">
                    正在搜索会话全文…
                  </div>
                ) : null}
                {sessions.length ? (
                  <Heading
                    label={search.history ? '会话' : '会话摘要'}
                    count={`${sessions.length}${search.history?.truncated ? '+' : ''}`}
                  />
                ) : null}
                {sessions.map((row, index) => render(row, names.length + Number(!!offer) + text.length + index))}
                {errors.length ? (
                  <div role="alert" className="text-destructive px-2 py-1 text-xs">
                    {errors.join(' ')}
                  </div>
                ) : null}
                {truncated ? (
                  <div role="status" className={notice}>
                    已达到扫描上限，仅显示部分本地结果。
                  </div>
                ) : null}
                {!rows.length && !loading && !errors.length && !truncated && bytes <= 1024 ? (
                  <div role="status" className={notice}>
                    {namesPending ? '正在读取工作区…' : '未找到匹配结果'}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {term && !loading
          ? '文件 ' + nameTotal + '，正文 ' + (search.files?.matches.length ?? 0) + (fileOnly ? '' : '，会话 ' + sessions.length)
          : ''}
      </div>
      {menu && !busy ? <ContextMenu menu={menu} onClose={closeMenu} /> : null}
    </div>
  );
}
