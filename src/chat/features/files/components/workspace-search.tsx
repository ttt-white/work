import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { isMyGo } from 'mygo-runtime';
import { IS_MAC } from '@/chat/shared/lib/workbench-shortcuts';
import { RefreshCw } from 'lucide-react';
import { folderIncludePattern, type ExplorerOptions } from '@/chat/features/files/lib/workspace-files';
import { useContentSearch, initialTextOptions } from '@/chat/features/files/lib/use-content-search';
import type { WorkspaceTextOptions } from '@/mygo';
import { createSearchFeedback, SearchField } from '../../../shared/components/search-field';
import { Button } from '@/chat/ui/button';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { useShellFields } from '@/chat/store';
import { cn } from '@/lib/class-names';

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

type ResultControls = {
  reset: () => void;
  cancel: () => void;
  selectContent: () => void;
  keyDown: (event: KeyboardEvent<HTMLElement>) => void;
};
export type SearchResultsProps = {
  explorer: ExplorerSearch | undefined;
  fallbackFiles: (() => string[]) | undefined;
  inputRef: React.RefObject<HTMLInputElement | null>;
  controls: React.Ref<ResultControls>;
  feedback: ReturnType<typeof createSearchFeedback>['update'];
  resultsId: string;
  search: ReturnType<typeof useContentSearch>;
  options: WorkspaceTextOptions;
  revision: number;
  term: string;
};

// The tree and the actual editing surface stay mounted while the optional
// results renderer loads. Native composition, selection and typing need no replay.
export function WorkspaceSearch({
  Results,
  explorer,
  fallbackFiles,
  children,
  autoFocus = true,
}: {
  Results: React.ComponentType<SearchResultsProps & { loadingFallback?: React.ReactNode; onLoadErrorClose?: () => void }>;
  explorer?: ExplorerSearch;
  fallbackFiles?: () => string[];
  children?: React.ReactNode;
  autoFocus?: boolean;
}) {
  const fileOnly = !!explorer;
  const resultsId = useId();
  const { shell, actions } = useShellFields('workspace', 'workspaceBusy', 'gitBusy', 'sessionHistoryBusy');
  const { workspace } = shell;
  const [initial] = useState(() => (explorer ? drafts.get(explorer.scope) : undefined));
  const [query, setQuery] = useState(initial?.query ?? '');
  const [options, setOptions] = useState(initial?.options ?? initialTextOptions);
  const [revision, refreshListing] = useState(0);
  const [disclosure, setDisclosure] = useState(0);
  const requestedFocus = useRef<'select' | 'end' | 'focus' | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const textOptions = useMemo(() => (fileOnly ? { ...options, explorer: true } : options), [options, fileOnly]);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useRef<ResultControls>(null);
  const [feedback] = useState(createSearchFeedback);
  const search = useContentSearch(workspace.path, textOptions, !fileOnly, initial?.text ? initial.query.trim() : '');
  const term = query.trim();
  const busy = shell.workspaceBusy || shell.gitBusy;
  const loading = search.filesPending || search.historyPending;
  const edit = (value: string) => {
    results.current?.reset();
    search.clear();
    setQuery(value);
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
        results.current?.selectContent();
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
        requestAnimationFrame(() => {
          if (document.activeElement === document.body && document.hasFocus())
            document.querySelector<HTMLElement>('[data-activity-item-id][aria-selected=true]')?.focus({ preventScroll: true });
        });
      }
      return;
    }
    if (!term || busy) return;
    // Full-text search can start before the optional list renderer is ready.
    if (event.key === 'Enter' && !event.altKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey || !(IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
        event.stopPropagation();
        if (isMyGo() && !loading && term.length >= 2 && new TextEncoder().encode(term).length <= 1024) {
          results.current?.selectContent();
          search.start(term);
        }
        return;
      }
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') event.preventDefault();
    results.current?.keyDown(event);
  };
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
              results.current?.cancel();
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
            loading={loading}
            feedback={feedback}
            edit={edit}
            changeOptions={(value) => {
              results.current?.cancel();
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
        {(!fileOnly || hasQuery) && (
          <div className="bg-sidebar absolute inset-0 flex min-h-0 flex-col overflow-auto" data-ignore-file-explorer-keys="true">
            <Results
              explorer={explorer}
              fallbackFiles={fallbackFiles}
              inputRef={inputRef}
              controls={results}
              feedback={feedback.update}
              resultsId={resultsId}
              search={search}
              options={options}
              revision={revision}
              term={term}
              {...(explorer && { loadingFallback: <PanelLoading label="搜索结果" />, onLoadErrorClose: explorer.close })}
            />
          </div>
        )}
      </div>
    </div>
  );
}
