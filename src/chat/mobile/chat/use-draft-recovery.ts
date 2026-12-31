import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type SetStateAction } from 'react';
import { mobileDraftStore } from './draft-recovery';
import type { DraftScope } from './draft-recovery';
import type { Draft } from '../workbench';

function recoveryRecord(scope: DraftScope, initial: Record<string, Draft>) {
  let current = initial;
  return {
    scope,
    initial,
    read: () => current,
    update: (drafts: Record<string, Draft>) => {
      current = drafts;
    },
  };
}

export function useDraftRecovery(host: string, project: string, branch: string) {
  const store = useMemo(() => {
    try {
      return mobileDraftStore(localStorage);
    } catch {
      return undefined;
    }
  }, []);
  const [enabled, setEnabled] = useState(() => {
    try {
      return store?.enabled(host) ?? false;
    } catch {
      return false;
    }
  });
  const [error, setError] = useState('');
  const record = useMemo(() => {
    const scope = { host, project, branch };
    let initial: Record<string, Draft> = {};
    try {
      initial = store?.load(scope) ?? {};
    } catch {
      /* Unavailable storage never blocks the composer. */
    }
    return recoveryRecord(scope, initial);
  }, [host, project, branch, store]);
  const [state, setState] = useState({ record, drafts: record.initial });
  const drafts = state.record === record ? state.drafts : record.initial;
  const setDrafts = (next: SetStateAction<Record<string, Draft>>) =>
    setState((previous) => ({
      record,
      drafts: typeof next === 'function' ? next(previous.record === record ? previous.drafts : record.initial) : next,
    }));
  useLayoutEffect(() => {
    record.update(drafts);
  }, [record, drafts]);
  const save = useCallback(() => {
    if (!enabled) return;
    try {
      store?.save(record.scope, record.read());
      setError('');
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法保存草稿恢复副本，请检查浏览器存储空间。');
    }
  }, [enabled, record, store]);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(save, 300);
    return () => window.clearTimeout(timer);
  }, [drafts, enabled, save]);
  useEffect(() => {
    const flush = () => save();
    const hide = () => {
      if (document.hidden) flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', hide);
    return () => {
      flush();
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [save]);
  return {
    drafts,
    setDrafts,
    enabled,
    error,
    toggle(value: boolean) {
      try {
        if (!store) throw new Error('浏览器存储不可用，草稿仍保留在当前页面。');
        store.setEnabled(host, value);
        setEnabled(value);
        setError('');
      } catch {
        setError('无法更改草稿恢复设置，请检查浏览器存储权限。');
      }
    },
  };
}
