import type { PluginSnapshot } from '../../../mygo.ts';
import { activePlugins, contributions, hasGrant, pluginRef, resolvePluginPage, type PluginPageTarget } from '../model.ts';

// Window-local, explicit handoff only. Never observe selectionchange or keep
// references to transcript nodes, message IDs, other replies or the clipboard.
export function desktopDraftTargets(snapshot: PluginSnapshot | null) {
  if (!snapshot) return [];
  return contributions(snapshot, 'leftSidebar').flatMap(({ manifest, item }) => {
    const scope = pluginRef(snapshot, manifest);
    const install = activePlugins(snapshot).find((i) => i.current.manifest === manifest);
    const capability = manifest.capabilities.includes('testing:web')
      ? 'testing:web'
      : manifest.capabilities.includes('testing:trial')
        ? 'testing:trial'
        : 'testing:desktop';
    if (
      !install ||
      manifest.execution !== 'sandboxed-ui' ||
      (item.leftSidebarFrame || item.frame) !== 'iframe' ||
      ![capability, 'chat:read'].every((cap) => manifest.capabilities.includes(cap) && hasGrant(install, scope, cap))
    )
      return [];
    return [{ scope, panel: item.id, name: manifest.name }];
  });
}
function same(a: PluginPageTarget, b: PluginPageTarget) {
  return (
    a.panel === b.panel &&
    a.scope.key === b.scope.key &&
    a.scope.hash === b.scope.hash &&
    a.scope.project === b.scope.project &&
    a.scope.identity === b.scope.identity &&
    a.scope.epoch === b.scope.epoch
  );
}
export function createDesktopDraft() {
  let staged: { target: PluginPageTarget; text: string; expires: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    staged = undefined;
  }
  function invalidate(snapshot: PluginSnapshot | null) {
    const value = staged;
    if (value && (value.expires <= Date.now() || !desktopDraftTargets(snapshot).some((t) => same(t, value.target)))) clear();
  }
  return {
    invalidate,
    stage(snapshot: PluginSnapshot | null, target: PluginPageTarget, text: string) {
      clear();
      if (
        !text.trim() ||
        text.includes('\0') ||
        new TextEncoder().encode(text).length > 120 * 1024 ||
        !desktopDraftTargets(snapshot).some((t) => same(t, target))
      )
        return;
      const page = resolvePluginPage(snapshot, target);
      if (!page) return;
      staged = { target, text, expires: Date.now() + 120000 };
      timer = setTimeout(clear, 120000);
      return page;
    },
    take(snapshot: PluginSnapshot | null, target: PluginPageTarget) {
      invalidate(snapshot);
      if (!staged || !same(staged.target, target)) throw Error('请在回复中选中文字，右键选择「作为测试草稿」');
      const { text } = staged;
      clear();
      return { text };
    },
  };
}
export const desktopDraft = createDesktopDraft();
