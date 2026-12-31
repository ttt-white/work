import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { PluginService, type PluginSnapshot, type Release, type Source } from '../../../mygo';
import { useShellActions } from '../../store';
import { pluginError, refreshPlugins } from '../client';
import { themeChoice } from '../appearance/theme-choice';
import type { PluginListEntry as Entry } from './market';
import type { CatalogCardHandlers } from './cards';

type Mode = 'git' | 'local-path' | 'sources' | 'development' | 'sdk' | 'uninstall' | 'rollback';
export function useMarketOperations(
  snapshot: PluginSnapshot | null,
  openEntry: CatalogCardHandlers['openEntry'],
  installed: (key: string) => void,
  removed: (key: string) => void,
) {
  const actions = useShellActions();
  const [mode, setMode] = useState<Mode | null>(null);
  const [target, select] = useState<Entry>();
  const [failedKey, setFailedKey] = useState('');
  const staged = useRef('');
  const session = useRef(0);
  const [updateProgress, setUpdateProgress] = useState<{ current: number; total: number } | null>(null);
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
    if (m.problems.length) {
      discard();
      throw new Error(m.problems.join('；'));
    }
    staged.current = '';
    await PluginService.install(next.id, true);
    if (started !== session.current) return;
    if (!next.replaces && m.execution === 'data') await applyAppearance(next.release);
    if (started !== session.current) return;
    show(null);
    if (!next.replaces && !oneClick) installed(m.key);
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
    const updates = entries.flatMap((e) => e.installed?.update ?? []);
    if (!snapshot || pending.current || !updates.length) return;
    const started = session.current;
    run(async () => {
      const failures: string[] = [];
      let firstFailure = '';
      try {
        for (const [index, release] of updates.entries()) {
          if (started !== session.current) return;
          const m = release.manifest;
          mark(m.key);
          setUpdateProgress({ current: index + 1, total: updates.length });
          try {
            const next = await PluginService.inspect(release.source, m.key, m.hash);
            staged.current = next.id;
            if (started !== session.current) {
              discard();
              return;
            }
            if (!next.replaces || next.release.manifest.problems.length)
              throw new Error(next.release.manifest.problems.join('；') || '插件已移除，请刷新后重试');
            staged.current = '';
            await PluginService.install(next.id, true);
          } catch (e) {
            const id = staged.current;
            staged.current = '';
            if (id) await PluginService.install(id, false).catch(() => {});
            if (started !== session.current) return;
            firstFailure ||= m.key;
            failures.push(m.name + '：' + pluginError(e));
          }
          const current = await refreshPlugins();
          if (
            !current ||
            current.project !== snapshot.project ||
            current.identity !== snapshot.identity ||
            current.epoch !== snapshot.epoch
          )
            return;
        }
        if (started === session.current && failures.length) {
          setFailedKey(firstFailure);
          fail(failures.join('；'));
        }
      } finally {
        setUpdateProgress(null);
      }
    });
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
    error,
    target,
    updateProgress,
    check,
    manage,
    updateAll,
  };
}
