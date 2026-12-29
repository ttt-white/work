import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { PluginService, type PluginReview, type PluginSnapshot, type Release, type Source } from '../../mygo';
import { useShellActions } from '../store';
import { grantPluginAccess, pluginError, refreshPlugins } from './client';
import { isRead, pluginRef } from './model';
import { themeChoice } from './theme-choice';
import type { PluginListEntry as Entry } from './market';
import type { CatalogCardHandlers } from './cards';

type Mode = 'git' | 'local-path' | 'sources' | 'development' | 'sdk' | 'review' | 'uninstall' | 'rollback' | 'updates';
export function useMarketOperations(
  snapshot: PluginSnapshot | null,
  openEntry: CatalogCardHandlers['openEntry'],
  installed: (key: string) => void,
  removed: (key: string) => void,
) {
  const actions = useShellActions();
  const [mode, setMode] = useState<Mode | null>(null);
  const [target, select] = useState<Entry>();
  const [review, setReview] = useState<PluginReview>();
  const [needsReview, setNeedsReview] = useState(false);
  const [failedKey, setFailedKey] = useState('');
  const staged = useRef('');
  const session = useRef(0);
  const [queue, setQueue] = useState<Release[]>([]);
  const [error, fail] = useState('');
  const [busyKey, mark] = useState<string | null>(null);
  const pending = useRef(false);
  function discard() {
    const id = staged.current;
    staged.current = '';
    if (id) void PluginService.install(id, false).catch(() => {});
  }
  // A read-only copy can keep the list and its scroll position. An approval
  // or an inspection in progress must never resume after a disconnect.
  const closePrevious = useEffectEvent(() => {
    if (mode) show(null);
  });
  useLayoutEffect(() => {
    const active = session.current;
    closePrevious();
    return () => {
      session.current = active + 1;
      discard();
    };
  }, [snapshot?.project, snapshot?.identity, snapshot?.epoch]);
  function show(next: Mode | null) {
    fail('');
    setFailedKey('');
    setMode(next);
    if (!next) {
      discard();
      select(undefined);
      setQueue([]);
      setReview(undefined);
      setNeedsReview(false);
    }
  }
  function run(work: () => Promise<unknown>, key = '') {
    if (!snapshot || pending.current) return;
    pending.current = true;
    mark(key);
    fail('');
    setFailedKey('');
    void Promise.resolve()
      .then(work)
      .then(() => refreshPlugins())
      .catch((e) => {
        setFailedKey(key);
        fail(pluginError(e));
      })
      .finally(() => {
        pending.current = false;
        mark(null);
      });
  }
  async function applyAppearance({ manifest }: Release) {
    const mode = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    const install = snapshot?.installed.find(
      ({ current }) => current.manifest.key === manifest.key && current.manifest.hash === manifest.hash,
    );
    const { choices, label } = themeChoice(manifest, snapshot?.selected ?? {}, mode, install);
    if (!choices.length) return;
    try {
      const undo = await PluginService.selectAppearance(choices);
      actions.notifyToast('正在使用 ' + label, () => {
        void PluginService.selectAppearance(undo)
          .then(refreshPlugins)
          .catch((e) => actions.notifyToast(pluginError(e)));
      });
    } catch (e) {
      actions.notifyToast('未能切换外观 · ' + pluginError(e));
    }
  }
  async function check(src: Source, key = '', hash = '', oneClick = false) {
    const started = session.current;
    const next = await PluginService.inspect(src, key, hash);
    staged.current = next.id;
    if (started !== session.current) {
      discard();
      return;
    }
    const m = next.release.manifest;
    if (
      oneClick &&
      (src.kind === 'catalog' || src.kind === 'builtin') &&
      m.execution === 'data' &&
      !next.replaces &&
      !m.main &&
      !m.capabilities.length &&
      !m.tasks.length &&
      !m.problems.length
    ) {
      staged.current = '';
      await PluginService.install(next.id, true);
      if (started === session.current) await applyAppearance(next.release);
      return;
    }
    setReview(next);
    setNeedsReview(false);
    show('review');
  }
  const handlers: CatalogCardHandlers = {
    openEntry,
    run,
    applyAppearance,
    failedKey,
    failure: error,
    readOnly: !snapshot,
    busy: !snapshot || busyKey !== null,
    busyKey: busyKey ?? '',
    checking: !!snapshot?.checking,
    active: snapshot?.selected ?? {},
    inspect: (r, oneClick) => run(() => check(r.source, r.manifest.key, r.manifest.hash, oneClick), r.manifest.key),
    confirm: (entry, mode) => {
      select(entry);
      show(mode);
    },
    copy: (value, success) =>
      void navigator.clipboard.writeText(value).then(
        () => actions.notifyToast(success),
        () => actions.notifyToast('无法复制到剪贴板'),
      ),
  };
  function updateAll(entries: Entry[]) {
    setQueue(entries.flatMap((e) => e.installed?.update ?? []));
    show('updates');
  }
  function nextUpdate() {
    const first = queue[0];
    if (!first) return;
    run(() => check(first.source, first.manifest.key, first.manifest.hash), first.manifest.key);
  }
  function recheck() {
    if (!review || !needsReview) return;
    const { source, manifest } = review.release;
    run(() => check(source, manifest.key, manifest.hash), manifest.key);
  }
  function accept(access?: 'project' | 'worklog') {
    if (!review || !snapshot || needsReview || staged.current !== review.id) return;
    const manifest = review.release.manifest;
    const scope = pluginRef(snapshot, manifest);
    const grants = access === 'project' ? manifest.capabilities.filter(isRead) : [];
    const worklog = access === 'worklog' && manifest.capabilities.includes('worklog:manage');
    const started = session.current;
    run(async () => {
      // Install consumes the approval even when publishing fails. A retry must
      // re-inspect the same pin and show a fresh review before another install.
      staged.current = '';
      try {
        await PluginService.install(review.id, true);
      } catch (e) {
        setNeedsReview(true);
        throw e;
      }
      if (started !== session.current) return;
      if (grants.length || worklog) {
        await refreshPlugins();
        if (started !== session.current) return;
        try {
          if (worklog) {
            await PluginService.grant(scope, 'worklog:manage', '', true);
            await refreshPlugins();
          } else await grantPluginAccess(scope, grants);
        } catch (error) {
          actions.notifyToast('插件已安装，请在插件详情中核对权限。' + pluginError(error));
        }
        if (started !== session.current) return;
      }
      if (!review.replaces && review.release.manifest.execution === 'data') await applyAppearance(review.release);
      if (started !== session.current) return;
      if (queue.length > 1) {
        setQueue(queue.slice(1));
        setReview(undefined);
        show('updates');
        return;
      }
      show(null);
      if (!review.replaces) installed(review.release.manifest.key);
    }, review.release.manifest.key);
  }
  function manage() {
    if (!target || (mode !== 'uninstall' && mode !== 'rollback')) return;
    const m = target.row.release.manifest;
    run(async () => {
      await PluginService.manage(m.key, m.hash, mode);
      show(null);
      if (mode === 'uninstall') removed(m.key);
    }, m.key);
  }
  return {
    handlers,
    show,
    mode,
    review,
    error,
    target,
    queue,
    check,
    accept,
    recheck,
    needsReview,
    manage,
    updateAll,
    nextUpdate,
  };
}
