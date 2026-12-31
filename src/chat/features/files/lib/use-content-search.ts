import { useEffect, useState } from 'react';
import { AppService, type SessionSearchResult, type WorkspaceSearchResult, type WorkspaceTextOptions } from '@/mygo';

export const initialTextOptions: WorkspaceTextOptions = {
  caseSensitive: false,
  wholeWord: false,
  useRegex: false,
  includePattern: '',
  excludePattern: '',
};

type ScanResult<T> = { request: object; value?: T; error?: string };

/** Separate generations: a slow history scan never hides an available file,
 * and changing a file glob doesn't read the user's logs all over again. */
export function useContentSearch(path: string, options: WorkspaceTextOptions, includeHistory = true, initialTerm = '') {
  const [request, setRequest] = useState<{ term: string } | null>(() => (initialTerm ? { term: initialTerm } : null));
  const [workspace, setWorkspace] = useState<(ScanResult<WorkspaceSearchResult> & { options: WorkspaceTextOptions }) | null>(
    null,
  );
  const [sessions, setSessions] = useState<ScanResult<SessionSearchResult> | null>(null);
  useEffect(() => {
    if (!request || !path) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      void AppService.searchWorkspaceText
        .with({ signal })(path, request.term, options)
        .then(
          (value) => {
            if (!signal.aborted) setWorkspace({ request, options, value });
          },
          (cause: unknown) => {
            if (signal.aborted) return;
            const message = String(cause);
            const error = message.includes('正则表达式无效')
              ? '正则表达式无效。'
              : message.includes('文件筛选条件无效')
                ? '文件筛选条件无效，请检查括号和范围。'
                : message.includes('文件筛选条件过长')
                  ? '文件筛选条件过长。'
                  : '无法搜索工作区正文，请刷新后重试。';
            setWorkspace({ request, options, error });
          },
        );
    }, 160);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [request, path, options]);
  useEffect(() => {
    if (!request || !includeHistory) return;
    const controller = new AbortController();
    const { signal } = controller;
    void AppService.searchSessionContent
      .with({ signal })(request.term)
      .then(
        (value) => {
          if (!signal.aborted) setSessions({ request, value });
        },
        () => {
          if (!signal.aborted) setSessions({ request, error: '无法搜索会话全文，请刷新后重试。' });
        },
      );
    return () => controller.abort();
  }, [request, includeHistory]);
  const files = workspace?.request === request && workspace.options === options ? workspace : null;
  const history = sessions?.request === request ? sessions : null;
  return {
    start: (term: string) => setRequest({ term }),
    clear: () => setRequest(null),
    active: !!request,
    filesPending: !!(request && path && !files),
    historyPending: includeHistory && !!request && !history,
    files: files?.value,
    history: history?.value,
    fileError: files?.error,
    historyError: history?.error,
  };
}
