import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { PluginService, type PluginSnapshot, type Release, type Source } from '../../../mygo';
import { useShellActions } from '../../store';
import { pluginError, refreshPlugins } from '../client';
import { themeChoice } from '../appearance/theme-choice';
import type { PluginListEntry as Entry } from './market';
import type { CatalogCardHandlers } from './cards';
import { clearMarketOperationError, runMarketOperation, useMarketOperation, type MarketOperation } from './market-operation';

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
  const session = useRef(0);
  const { busyKey, error, failedKey, updateProgress } = useMarketOperation();
  // Navigation only detaches view callbacks. The shared operation separately
  // invalidates inspections when the service disconnects or its scope changes.
  const closePrevious = useEffectEvent(() => {
    if (mode) show(null);
  });
  useLayoutEffect(() => {
    const active = session.current;
    closePrevious();
    return () => {
      session.current = active + 1;
    };
  }, [snapshot?.project, snapshot?.identity, snapshot?.epoch]);
  function show(next: Mode | null) {
    clearMarketOperationError();
    setMode(next);
    if (!next) {
      select(undefined);
    }
  }
  function run(work: (operation: MarketOperation) => Promise<unknown>, key = '') {
    runMarketOperation(snapshot, work, key);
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
  async function check(operation: MarketOperation, src: Source, key = '', hash = '', oneClick = false) {
    if (!operation.isCurrent()) return;
    const started = session.current;
    const next = await PluginService.inspect(src, key, hash);
    let staged = next.id;
    try {
      if (!operation.isCurrent()) return;
      const m = next.release.manifest;
      if (m.problems.length) throw new Error(m.problems.join('；'));
      staged = '';
      await PluginService.install(next.id, true);
      if (!operation.isCurrent()) return;
      if (!next.replaces && m.execution === 'data') await applyAppearance(next.release);
      if (!operation.isCurrent() || started !== session.current) return;
      show(null);
      if (!next.replaces && !oneClick) installed(m.key);
    } finally {
      if (staged) await PluginService.install(staged, false).catch(() => {});
    }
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
    inspect: (r, oneClick) =>
      run((operation) => check(operation, r.source, r.manifest.key, r.manifest.hash, oneClick), r.manifest.key),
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
    if (!snapshot || !updates.length) return;
    run(async (operation) => {
      const failures: string[] = [];
      let firstFailure = '';
      for (const [index, release] of updates.entries()) {
        if (!operation.isCurrent()) return;
        const m = release.manifest;
        operation.update({ busyKey: m.key, updateProgress: { current: index + 1, total: updates.length } });
        let staged = '';
        try {
          const next = await PluginService.inspect(release.source, m.key, m.hash);
          staged = next.id;
          if (!operation.isCurrent()) return;
          if (!next.replaces || next.release.manifest.problems.length)
            throw new Error(next.release.manifest.problems.join('；') || '插件已移除，请刷新后重试');
          staged = '';
          await PluginService.install(next.id, true);
        } catch (e) {
          if (!operation.isCurrent()) return;
          firstFailure ||= m.key;
          failures.push(m.name + '：' + pluginError(e));
        } finally {
          if (staged) await PluginService.install(staged, false).catch(() => {});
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
      if (failures.length) {
        operation.update({ failedKey: firstFailure, error: failures.join('；') });
      }
    });
  }
  function manage() {
    if (!target || (mode !== 'uninstall' && mode !== 'rollback')) return;
    const m = target.row.release.manifest;
    const started = session.current;
    run(async () => {
      await PluginService.manage(m.key, m.hash, mode);
      if (started !== session.current) return;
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
