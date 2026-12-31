import { createContext, useContext, useState } from 'react';
import { projectNameFor } from '../../features/sidebar/lib/sidebar-projects';
import { WorktreeCatalogContext } from '../../features/workspace/lib/use-worktree-catalog';
import { useShellActions, useShellFields } from '../../store';
import { usePlugins } from '../client';
import { hasGrant, pendingPluginGrants, projectCapability, resolvePluginPage, type PluginPageTarget } from '../model';
import { pageKey } from './page-assets';

// An iframe can suggest the position of its button, never a project or grant.
// Invalid or out-of-frame coordinates fall back to the Work toolbar.
export function projectAnchor(frame: HTMLIFrameElement, params: unknown) {
  const rect = (params as { anchor?: DOMRectInit } | null)?.anchor;
  if (!rect) return;
  const { x, y, width, height } = rect;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > frame.clientWidth + 1 ||
    y + height > frame.clientHeight + 1
  )
    return;
  return {
    frame,
    getBoundingClientRect() {
      const bounds = frame.getBoundingClientRect();
      return new DOMRect(bounds.x + x, bounds.y + y, width, height);
    },
  };
}
type Anchor = ReturnType<typeof projectAnchor>;
export const ProjectPickerContext = createContext<{
  key: string;
  displayName: string;
  open: (anchor?: Anchor) => void;
  setBlocked: (blocked: boolean) => void;
  enableUpdates: () => void;
} | null>(null);

export const projectMethods = [
  'work.openProjectPicker',
  'work.currentProject',
  'work.setProjectSwitchBlocked',
  'work.enableProjectUpdates',
];

export function usePluginProjects(target: PluginPageTarget | null) {
  const actions = useShellActions();
  const catalog = useContext(WorktreeCatalogContext);
  const { shell } = useShellFields('workspace');
  const { snapshot } = usePlugins();
  const [opened, show] = useState<{ key: string; anchor: Anchor } | null>(null);
  const [blockedPage, block] = useState<string | null>(null);
  const page = target && resolvePluginPage(snapshot, target);
  const targetKey = target ? pageKey(target) : '';
  if (opened && (!page || opened.key !== targetKey)) show(null);
  if (!target || !catalog || !page) return null;
  const install = snapshot?.installed.find((i) => i.current.manifest.key === target.scope.key);
  const path = target.scope.project;
  if (!install || shell.workspace.path !== path) return null;
  const name = catalog.projectMeta[path]?.displayName || projectNameFor(path, shell.workspace.recent);
  const capability = projectCapability(page);
  const key = targetKey;
  const open = (anchor?: Anchor) => show({ key, anchor });
  // All pages get the host toolbar. Only an authorized sandbox can read its name.
  const bridge = {
    key,
    displayName: capability && hasGrant(install, target.scope, capability) ? name : '',
    open,
    setBlocked: (blocked: boolean) => block(blocked ? key : null),
    enableUpdates: () => actions.enablePluginProjectUpdates(target),
  };
  // Message access is optional until the user explicitly selects a message.
  // A native process can start in the home directory without Work passing any project path.
  const missing =
    page.manifest.execution === 'trusted-native' ? [] : pendingPluginGrants(install).filter((cap) => cap !== 'chat:read');
  return {
    bridge,
    missing,
    control: {
      name,
      path,
      open,
      expanded: opened?.key === key,
      anchor: opened?.key === key ? opened.anchor : undefined,
      catalog,
      target,
      blocked: blockedPage === key,
      close: () => show(null),
    },
  };
}

export type ProjectControl = NonNullable<ReturnType<typeof usePluginProjects>>['control'];
