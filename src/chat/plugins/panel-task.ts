import type { Manifest, PluginRef, PluginSnapshot } from '../../mygo.ts';
import { activePlugins, enabledTasks, featureEnabled } from './model.ts';

// Published v1 panels may still use the original method name.
export const panelTaskMethods = ['work.openTask', 'chat.openTask'];
export type TaskDestination = 'workbench' | 'orchestration' | 'automation';

// A panel can ask the renderer for an editable draft. This method is never
// registered on the Worker and cannot launch an agent or save a schedule.
export function supportsPanelTask(surface: string, manifest: Manifest) {
  return (
    surface === 'panels' &&
    manifest.tasks.some((task) => task.slash) &&
    manifest.capabilities.some((c) => c === 'agent:launch' || c === 'automation:write')
  );
}

export function panelTaskManifest(snapshot: PluginSnapshot | null, scope: PluginRef) {
  if (
    !snapshot ||
    !scope.identity ||
    !scope.project ||
    snapshot.epoch !== scope.epoch ||
    snapshot.identity !== scope.identity ||
    snapshot.project !== scope.project
  )
    return;
  const install = activePlugins(snapshot).find(
    ({ current }) => current.manifest.key === scope.key && current.manifest.hash === scope.hash,
  );
  if (!install || (install.current.manifest.main && !install.running)) return;
  return { ...install.current.manifest, tasks: enabledTasks(install) };
}

export function panelTask(snapshot: PluginSnapshot | null, scope: PluginRef, params: unknown) {
  const manifest = panelTaskManifest(snapshot, scope);
  if (!manifest) throw new Error('请在当前本机项目中重新打开插件');
  const { command, destination, input } = (params ?? {}) as Record<string, unknown>;
  const task = manifest.tasks.find((t) => t.id === command && t.slash);
  if (
    !task ||
    typeof input !== 'string' ||
    !input.trim() ||
    input.includes('\0') ||
    input.length > 64 * 1024 ||
    new TextEncoder().encode(input).length > 64 * 1024
  )
    throw new Error('未声明此任务命令，或任务内容为空、无效或超过 64 KiB');
  if (destination !== 'workbench' && destination !== 'orchestration' && destination !== 'automation')
    throw new Error('未知的任务目标');
  if (!manifest.capabilities.includes(destination === 'automation' ? 'automation:write' : 'agent:launch'))
    throw new Error('插件没有声明此任务所需的权限');
  return {
    kind: 'task',
    manifest,
    task,
    text: input,
    message: false,
    project: scope.project,
    groupId: '',
    destination,
    scope,
  } as const;
}

export const openDraftMethod = 'task.openDraft';

export const openAutomationMethod = 'work.openAutomation';
export function panelAutomation(snapshot: PluginSnapshot | null, scope: PluginRef, params: unknown) {
  const manifest = panelTaskManifest(snapshot, scope);
  const install = activePlugins(snapshot).find(
    (i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash,
  );
  const { actionId, draft = {} } = (params ?? {}) as Record<string, unknown>;
  const item = manifest?.items.find((i) => i.kind === 'automationActions' && i.action === 'worker.run' && i.id === actionId);
  if (
    !manifest ||
    !install?.trusted ||
    !manifest.capabilities.includes('automation:run') ||
    !item ||
    !featureEnabled(install, item.kind, item.id)
  )
    throw Error('请检查本机项目和插件自动化权限');
  if (
    !draft ||
    typeof draft !== 'object' ||
    Array.isArray(draft) ||
    Object.values(draft).some((v) => typeof v !== 'boolean' && typeof v !== 'string') ||
    new TextEncoder().encode(JSON.stringify(draft)).length > 65536
  )
    throw Error('自动化参数无效或超过 64 KiB');
  return {
    kind: 'pluginAutomation',
    manifest,
    item,
    scope,
    source: { draft: draft as Record<string, string | boolean> },
  } as const;
}

export const openBuildMethod = 'work.openBuildAutomation';

// Only forward the visible panel's draft. The native editor obtains its own
// preview from the verified Worker. No schedule or consent comes from the iframe.
export function panelBuild(snapshot: PluginSnapshot | null, scope: PluginRef, params: unknown) {
  const manifest = panelTaskManifest(snapshot, scope);
  const install = activePlugins(snapshot).find(
    (i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash,
  );
  const { actionId, draft, mode } = (params ?? {}) as Record<string, unknown>;
  const item = manifest?.items.find((i) => i.kind === 'automationActions' && i.action === 'build.pipeline' && i.id === actionId);
  if (
    !manifest ||
    !install?.trusted ||
    !manifest.capabilities.includes('build:automation') ||
    !item ||
    !featureEnabled(install, item.kind, item.id)
  )
    throw new Error('请检查当前本机项目和构建插件授权');
  if (
    !draft ||
    typeof draft !== 'object' ||
    Array.isArray(draft) ||
    (mode !== 'build' && mode !== 'inspect') ||
    new TextEncoder().encode(JSON.stringify(draft)).length > 65536
  )
    throw new Error('流水线配置无效或超过 64 KiB');
  const { target, values } = draft as Record<string, unknown>;
  if (!target || typeof target !== 'object' || !values || typeof values !== 'object') throw new Error('请先选择流水线');
  const { kind, key } = target as Record<string, unknown>;
  if ((kind !== 'product' && kind !== 'project') || typeof key !== 'string' || !key || key.length > 160)
    throw new Error('流水线目标无效');
  return { kind: 'build', manifest, item, scope, source: { mode, draft: { target: { kind, key }, values } } } as const;
}

// Open the standard review dialog with both available actions. Never accept a
// workspace, model, approval, or execution destination from an isolated frame.
export function panelDraft(snapshot: PluginSnapshot | null, scope: PluginRef, params: unknown) {
  const { taskId, input } = (params ?? {}) as Record<string, unknown>;
  const manifest = panelTaskManifest(snapshot, scope);
  if (!manifest) throw new Error('请先打开本机工作区，再从插件发起任务');
  const destination = manifest.capabilities.includes('agent:launch') ? 'workbench' : 'automation';
  const intent = panelTask(snapshot, scope, { command: taskId, input, destination });
  const { destination: _target, ...draft } = intent;
  return draft;
}
