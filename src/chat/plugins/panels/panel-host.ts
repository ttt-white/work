import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react';
import version from '../../../../internal/plugins/protocol/version.json';
import { events, PluginService, type PluginRef } from '../../../mygo';
import { getPlugins, requestPlugin, usePlugins } from '../client';
import { tracePlugin } from './debug-events';
import { enabledTasks, featureEnabled, hasAuthorization, resolvePluginPage, type Extension } from '../model';
import {
  openAutomationMethod,
  panelAutomation,
  openBuildMethod,
  panelBuild,
  openDraftMethod,
  panelDraft,
  panelTask,
  panelTaskMethods,
  supportsPanelTask,
} from './panel-task';

if (version.major !== 0 || version.protocol !== 0) throw new Error('插件开发包的接口类型与宿主不一致');
export const panelAPIVersion = Object.freeze({ ...version, major: version.major, protocol: version.protocol });

// Feature changes update the live API without replacing the view or its draft.
export function usePanelMethods({ manifest, item }: Extension, page: boolean, allowPreview = true) {
  const { snapshot } = usePlugins();
  const install = snapshot?.installed.find(
    (i) => i.enabled && i.current.manifest.key === manifest.key && i.current.manifest.hash === manifest.hash,
  );
  const active = !!install && item.kind === 'panels' && featureEnabled(install, page ? 'leftSidebar' : item.kind, item.id);
  const allowPage = active && !page && !!item.leftSidebarTitle && featureEnabled(install, 'leftSidebar', item.id);
  const allowAutomation =
    active &&
    install.trusted &&
    manifest.capabilities.includes('automation:run') &&
    manifest.items.some(
      (i) => i.kind === 'automationActions' && i.action === 'worker.run' && featureEnabled(install, i.kind, i.id),
    );
  const allowBuild =
    active &&
    install.trusted &&
    manifest.capabilities.includes('build:automation') &&
    manifest.items.some(
      (i) => i.kind === 'automationActions' && i.action === 'build.pipeline' && featureEnabled(install, i.kind, i.id),
    );
  const allowTask = active && supportsPanelTask(item.kind, { ...manifest, tasks: enabledTasks(install) });
  const previews = active && allowPreview;
  const workspacePreview = previews && !!snapshot?.identity && hasAuthorization(install, 'workspace:read');
  return useMemo(
    () => [
      ...(previews ? ['preview.create', 'preview.resolve', 'preview.open', 'preview.close'] : []),
      ...(workspacePreview ? ['preview.file'] : []),
      ...(allowTask ? [...panelTaskMethods, openDraftMethod] : []),
      ...(allowPage ? ['work.openPage'] : []),
      ...(allowAutomation ? [openAutomationMethod] : []),
      ...(allowBuild ? [openBuildMethod] : []),
    ],
    [allowTask, allowPage, allowBuild, allowAutomation, previews, workspacePreview],
  );
}

export function panelAction(node: HTMLElement, scope: PluginRef, id: string, method: string, params: unknown) {
  // The only possible page destination is this live panel's own menu entry.
  const activated = 'userActivation' in navigator && navigator.userActivation.isActive;
  const focused = document.activeElement === node || (node.shadowRoot && activated);
  if (document.hidden || !focused || !node.getClientRects().length) throw new Error('请在可见的插件面板中操作');
  if (method === openBuildMethod || method === openAutomationMethod) {
    if (!activated) throw new Error('请点击面板中的自动化按钮');
    requestPlugin((method === openBuildMethod ? panelBuild : panelAutomation)(getPlugins(), scope, params));
  } else if (method === 'work.openPage') {
    if (!activated) throw new Error('请在可见的插件面板中点击打开页面');
    const target = resolvePluginPage(getPlugins(), { scope, panel: id });
    if (!target) throw new Error('插件或项目已变化，请重新打开面板');
    requestPlugin({ kind: 'page', ...target });
  } else {
    const intent = method === openDraftMethod ? panelDraft : panelTask;
    requestPlugin(intent(getPlugins(), scope, params));
  }
  return { opened: true };
}

export async function callPanel(
  scope: PluginRef,
  surface: string,
  nonce: string,
  method: string,
  params: unknown,
  signal: AbortSignal,
) {
  const raw = JSON.stringify(params ?? {});
  if (
    !raw ||
    raw.length >
      (method === 'testing.assets.import'
        ? 16 << 20
        : method.startsWith('testing.assets.')
          ? 2 << 20
          : method === 'plugin.request' || method === 'storage.set'
            ? (256 << 10) + 1024
            : 128 << 10)
  )
    throw new Error('插件请求过大');
  // Let a focused editor's submitted write finish through immediate navigation.
  // The backend still checks the instance, grant, hash and revision before saving.
  const call = method === 'worklog.edit' ? PluginService.frameCall : PluginService.frameCall.with({ signal });
  const reply = await call(scope, surface, nonce, method, raw);
  return JSON.parse(reply) as unknown;
}

type Emit = (event: string, payload: unknown) => void;

// A hidden page cannot issue interactive requests. Defer data notifications so
// its listeners can read fresh data on return. Bound the queue even for Workers.
export function usePanelEvents(visible: boolean, emit: Emit) {
  const queue = useRef(new Map<string | symbol, [string, unknown]>());
  const active = useRef({ visible, emit });
  useLayoutEffect(() => {
    active.current = { visible, emit };
  }, [visible, emit]);
  const deliver = useEffectEvent(emit);
  useEffect(() => {
    deliver('visibility.changed', { visible });
    if (visible) {
      for (const [event, payload] of queue.current.values()) deliver(event, payload);
      queue.current.clear();
    }
  }, [visible]);
  return useCallback((event: string, payload: unknown) => {
    if (active.current.visible) return active.current.emit(event, payload);
    const changes = queue.current;
    // State changes supersede older values. Worker posts are discrete messages.
    const data = payload as { key?: string; date?: string; paneKey?: string } | null;
    const key = event.startsWith('post:') ? Symbol() : JSON.stringify([event, data?.key ?? data?.date ?? data?.paneKey]);
    if (changes.size >= 64 && !changes.has(key)) changes.delete(changes.keys().next().value!);
    changes.set(key, [event, payload]);
  }, []);
}

export function subscribePanel(scope: PluginRef, id: string, nonce: string, emit: Emit) {
  const debug = JSON.stringify(scope);
  return events.pluginSignaled.on((signal) => {
    if (
      signal.key !== scope.key ||
      signal.hash !== scope.hash ||
      ((signal.identity !== scope.identity || signal.epoch !== scope.epoch) &&
        !(
          signal.identity === '' &&
          signal.epoch === '' &&
          getPlugins()?.installed.some(
            (i) =>
              i.enabled &&
              i.running &&
              i.current.manifest.key === scope.key &&
              i.current.manifest.hash === scope.hash &&
              i.current.manifest.service?.scope === 'application',
          )
        )) ||
      (signal.instance && signal.instance !== nonce)
    )
      return;
    tracePlugin(debug, '事件', signal.type);
    if (signal.type === 'panel.post') {
      const post = JSON.parse(signal.data);
      if (typeof post.event !== 'string' || (post.panel && post.panel !== id && post.panel.id !== id)) return;
      emit('post:' + post.event, post.payload);
    } else if (
      [
        'storage.changed',
        'settings.changed',
        'worklog.changed',
        'project.linksChanged',
        'testing.runs.changed',
        'testing.assets.changed',
        'workspace.changed',
        'agent.status.changed',
        'editor.typography.changed',
      ].includes(signal.type)
    ) {
      emit(signal.type, JSON.parse(signal.data));
    }
  });
}

export function designTokens(preview?: string) {
  const node = document.documentElement,
    styles = getComputedStyle(node);
  const tokens: Record<string, string> = {};
  for (const name of [
    'background',
    'foreground',
    'border',
    'input',
    'card',
    'card-foreground',
    'primary',
    'primary-foreground',
    'accent',
    'accent-foreground',
    'muted',
    'muted-foreground',
    'popover',
    'popover-foreground',
    'floating-surface',
    'floating-border',
    'floating-border-default',
    'panel-surface',
    'panel-border-default',
    'menu-border-default',
    'menu-separator',
    'menu-separator-default',
    'ring',
    'destructive',
    'destructive-fill',
    'destructive-foreground',
    'theme-accent',
    'secondary',
    'secondary-foreground',
    'status-success',
    'status-warning',
    'status-warning-text',
    'sidebar',
    'sidebar-foreground',
    'sidebar-border',
    'sidebar-accent',
    'sidebar-accent-foreground',
    'sidebar-ring',
  ]) {
    const value = styles.getPropertyValue('--' + name).trim();
    if (value && CSS.supports('color', value)) tokens['--work-' + name] = value;
  }
  const radius = styles.getPropertyValue('--radius').trim();
  if (radius && CSS.supports('border-radius', radius)) tokens['--work-radius'] = radius;
  for (const [source, target, property] of [
    ['--work-ui-form-font-size', '--work-form-font-size', 'font-size'],
    ['--work-ui-shadow-floating', '--work-shadow-floating', 'box-shadow'],
    ['--work-ui-duration-fast', '--work-duration-fast', 'transition-duration'],
  ]) {
    const value = styles.getPropertyValue(source!).trim();
    if (value && CSS.supports(property!, value)) tokens[target!] = value;
  }
  if (preview) {
    const dark = preview === 'dark';
    for (const k of ['background', 'card', 'popover', 'panel-surface', 'floating-surface'])
      tokens['--work-' + k] = dark ? '#1c1c1e' : '#ffffff';
    for (const k of ['foreground', 'card-foreground', 'popover-foreground']) tokens['--work-' + k] = dark ? '#f5f5f7' : '#1d1d1f';
    tokens['--work-primary'] = dark ? '#0974df' : '#0066d6';
    tokens['--work-primary-foreground'] = '#ffffff';
    tokens['--work-muted'] = dark ? '#242426' : '#f5f5f7';
    tokens['--work-muted-foreground'] = dark ? '#acacb2' : '#626268';
    tokens['--work-secondary'] = tokens['--work-muted']!;
    tokens['--work-secondary-foreground'] = tokens['--work-foreground']!;
    tokens['--work-accent'] = dark ? '#353538' : '#ededf0';
    tokens['--work-accent-foreground'] = tokens['--work-foreground']!;
    tokens['--work-ring'] = dark ? '#67b1ff' : '#0066d6';
    tokens['--work-theme-accent'] = dark ? '#67b1ff' : '#0062ce';
    tokens['--work-destructive-fill'] = dark ? '#d83b31' : '#de332a';
    tokens['--work-destructive-foreground'] = '#ffffff';
    tokens['--work-destructive'] = dark ? '#ff8a80' : '#b42318';
    tokens['--work-status-success'] = dark ? '#75d697' : '#1d6a32';
    tokens['--work-status-warning-text'] = dark ? '#ffd60a' : '#8b5d00';
    tokens['--work-border'] = dark ? '#3a3a3c' : '#dedee3';
    tokens['--work-input'] = dark ? '#48484a' : '#d1d1d6';
    for (const k of ['floating-border-default', 'panel-border-default', 'menu-border-default', 'menu-separator-default'])
      tokens['--work-' + k] = tokens['--work-border']!;
    tokens['--work-sidebar'] = tokens['--work-muted']!;
    tokens['--work-sidebar-foreground'] = tokens['--work-foreground']!;
    tokens['--work-sidebar-accent'] = tokens['--work-accent']!;
    tokens['--work-sidebar-accent-foreground'] = tokens['--work-foreground']!;
    tokens['--work-sidebar-border'] = tokens['--work-border']!;
    tokens['--work-sidebar-ring'] = tokens['--work-ring']!;
    return { colorScheme: preview, tokens };
  }
  const material =
    node.dataset['workMaterial'] === 'liquid' &&
    !node.hasAttribute('data-work-opaque') &&
    node.dataset['workTransparency'] !== 'reduced'
      ? 'liquid'
      : undefined;
  return { colorScheme: node.classList.contains('dark') ? 'dark' : 'light', tokens, material };
}
