import { useCallback, useEffect, useRef, useState } from 'react';
import { AppService, type GitHistoryPage } from '@/mygo';
import type { FileTabState } from '@/chat/store';
import { graphPreference, resolveGraphFilter, type GraphFilter } from './git-graph';
import { useSidebarPreferences } from './use-sidebar-preferences';

type History = { page?: GitHistoryPage; loading: boolean; error: string };
type Viewport = { top: number; selected: string; width: number; filter: string; depth: number };
const views = new WeakMap<FileTabState, Viewport>();
const empty: History = { loading: true, error: '' };

export function useGitGraphHistory(tab: FileTabState, owner: string, workspaceKey: string) {
  const path = tab.projectPath;
  const [{ filter }, saveFilter] = useSidebarPreferences('work.git-graph.filter:' + owner, graphPreference);
  const filterKey = JSON.stringify(filter);
  const [initial] = useState<Viewport>(() => views.get(tab) ?? { top: 0, selected: '', width: 132, filter: filterKey, depth: 0 });
  const viewportRef = useRef({ ...initial });
  const readTop = useCallback(() => viewportRef.current.top, []);
  const writeTop = useCallback((top: number) => {
    viewportRef.current.top = top;
  }, []);
  const saveWidth = useCallback((width: number) => {
    viewportRef.current.width = width;
  }, []);
  const [state, setState] = useState<History>(empty);
  const [selected, setSelected] = useState(initial.selected);
  const [revealId, setRevealId] = useState('');
  const active = useRef<AbortController | null>(null);
  const range = useRef<GitHistoryPage | undefined>(undefined);
  const choose = useCallback((hash: string) => {
    viewportRef.current.selected = hash;
    setSelected(hash);
    setRevealId('');
  }, []);
  const fetchPage = useCallback(
    async (append: boolean, preferHead = false) => {
      if (append && (active.current || !range.current?.more)) return;
      active.current?.abort();
      const ctrl = new AbortController();
      active.current = ctrl;
      const { signal } = ctrl;
      const viewport = viewportRef.current;
      const reset = viewport.filter !== filterKey;
      if (reset) {
        range.current = undefined;
        viewport.top = 0;
        viewport.depth = 0;
        viewport.filter = filterKey;
        choose('');
      }
      setState((prev) => (reset ? empty : { ...prev, loading: true, error: '' }));
      let prior = append ? range.current : undefined;
      let items = prior?.items ?? [];
      const targetDepth = viewport.depth;
      let recovered = false;
      const ids = new Set(items.map((item) => item.hash));
      const startFilter = JSON.parse(filterKey) as GraphFilter;
      let next = startFilter;
      try {
        for (;;) {
          const page = await AppService.gitHistory.with({ signal })(path, {
            mode: Array.isArray(next) ? 'chosen' : next,
            refs: Array.isArray(next) ? next : [],
            offset: items.length,
            token: prior?.token ?? '',
          });
          if (signal.aborted) return;
          if (page.historyChanged) {
            if (recovered) throw new Error('历史记录再次发生变化。请刷新 Git 图后重试');
            recovered = true;
            prior = undefined;
            items = [];
            ids.clear();
            continue;
          }
          next = resolveGraphFilter(next, page);
          const prevCount = items.length;
          const fresh = page.items.filter((item) => {
            if (ids.has(item.hash)) return false;
            ids.add(item.hash);
            return true;
          });
          items = items.concat(fresh);
          prior = { ...page, items, more: page.more && !!fresh.length };
          if (
            !prior.more ||
            (items.length >= targetDepth && (prevCount >= targetDepth || !viewport.selected || ids.has(viewport.selected)))
          )
            break;
        }
        const adopted = JSON.stringify(next);
        if (adopted !== filterKey) {
          viewport.filter = adopted;
          saveFilter({ filter: next });
        }
        range.current = prior;
        viewport.depth = items.length;
        if (preferHead && ids.has(prior.head)) {
          choose(prior.head);
          setRevealId(prior.head);
        } else if (!ids.has(viewport.selected)) {
          if (viewport.selected) viewport.top = 0;
          choose(items[0]?.hash ?? '');
        }
        setState({ page: prior, loading: false, error: '' });
      } catch (e) {
        if (!signal.aborted)
          setState((prev) => ({ ...prev, loading: false, error: e instanceof Error ? e.message : '无法加载 Git 历史记录' }));
      } finally {
        if (active.current === ctrl) active.current = null;
      }
    },
    [path, filterKey, choose, saveFilter],
  );
  useEffect(() => {
    views.set(tab, viewportRef.current);
    void fetchPage(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [tab, fetchPage, workspaceKey]);
  const change = (next: GraphFilter) => {
    if (JSON.stringify(next) !== filterKey) saveFilter({ filter: next });
  };
  const reveal = (hash: string) => setRevealId(hash);
  return {
    ...state,
    filter,
    change,
    selected,
    choose,
    reveal,
    revealId,
    readTop,
    writeTop,
    initialWidth: initial.width,
    saveWidth,
    fetchPage,
  };
}
