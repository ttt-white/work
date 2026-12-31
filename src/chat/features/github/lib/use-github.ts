import { isMyGo } from 'mygo-runtime';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AppService, events, type GitHubProject, type GitHubPullRequest, type GitHubReadTarget } from '@/mygo';
import { useShellActions } from '@/chat/store';
import { githubSettingsId, isOpenPull, pullTarget } from './github-pulls';
import { isRemote } from '../../../shared/lib/remote-window';
import { useScopedRead } from '../../../shared/lib/use-scoped-read';

const readProjects = (signal: AbortSignal) => AppService.listGitHubProjects.with({ signal })();
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

// One event subscription per local desktop window. Network polling and read
// receipts belong to the host process, even while this window is minimized.
export function useGitHubState() {
  const actions = useShellActions();
  const enabled = isMyGo() && !isRemote;
  const [revision, setRevision] = useState(0);
  const [dialog, show] = useState<{ path: string; pullNumber?: number }>();
  const { value, error } = useScopedRead(enabled, readProjects, revision, 'github');
  // Keep the full snapshot for the merge dialog while remote branch cleanup runs.
  const projects = useMemo(
    () =>
      new Map(
        (Array.isArray(value) ? value : []).map((project) => [
          project.path,
          { ...project, pulls: project.pulls.filter(isOpenPull) },
        ]),
      ),
    [value],
  );
  const reload = () => setRevision((n) => n + 1);
  useEffect(() => {
    if (!enabled) return;
    const changed = events.githubInboxChanged.on(reload);
    const clicked = events.githubInboxClicked.on((path) => {
      reload();
      show({ path });
    });
    return () => {
      changed();
      clicked();
    };
  }, [enabled]);
  const recoverOnFocus = enabled && (projects.size > 0 || !!error);
  useEffect(() => {
    if (!recoverOnFocus) return;
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [recoverOnFocus]);
  function settings(path: string) {
    show(undefined);
    actions.openSettings('project', path, githubSettingsId);
  }
  function open(path: string) {
    if (projects.has(path)) show({ path });
    else settings(path);
  }
  function openPull(path: string, pullNumber: number) {
    const project = projects.get(path);
    const pull = project?.pulls.find((row) => row.number === pullNumber);
    if (!project) return settings(path);
    if (!pull) return open(path);
    if (pull.unread) mark([pullTarget(project, pull)], true);
    show({ path, pullNumber });
  }
  function run(task: Promise<void>) {
    void task.catch((cause: unknown) => actions.notifyToast(message(cause))).finally(reload);
  }
  function mark(targets: GitHubReadTarget[], read: boolean) {
    if (targets.length) run(AppService.markGitHubPulls(targets, read));
  }
  function visit(project: GitHubProject, pull: GitHubPullRequest) {
    window.open('https://' + project.repository + '/pull/' + pull.number, '_blank', 'noopener,noreferrer');
    if (pull.unread) mark([pullTarget(project, pull)], true);
  }
  const refresh = (path: string) => run(AppService.refreshGitHubProject(path));
  return {
    enabled,
    projects,
    error,
    dialog: dialog && Array.isArray(value) ? value.find((project) => project.path === dialog.path) : undefined,
    dialogPullNumber: dialog?.pullNumber,
    close: () => show(undefined),
    open,
    openPull,
    settings,
    reload,
    refresh,
    mark,
    visit,
  };
}
export const GitHubContext = createContext<ReturnType<typeof useGitHubState> | null>(null);
export function useGitHub() {
  const value = useContext(GitHubContext);
  if (!value) throw new Error('GitHub 服务不可用');
  return value;
}
