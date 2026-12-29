import { AGENT_SPECS } from './agent-registry.ts';
import type { AgentDef, AgentId, AgentSelection, PermissionMode } from '@/chat/types';
import type { Model } from '@/mygo';

export const AGENT_NAMES = Object.fromEntries([
  ...AGENT_SPECS.map((row) => [row.id, row.label]),
  ['cursor', '历史智能体'],
]) as Record<AgentId, string>;
export const AGENT_ORDER = AGENT_SPECS.map((row) => row.id);
export const AGENT_PERMISSION_MODES = Object.fromEntries([
  ...AGENT_SPECS.map((row) => [row.id, row.permissions]),
  ['cursor', ['ask', 'full-access']],
]) as Record<AgentId, PermissionMode[]>;

export function chatPermissionMode(agent: AgentId, value: unknown): PermissionMode {
  return AGENT_PERMISSION_MODES[agent].find((mode) => mode === value) ?? 'ask';
}

export function perAgent<T>(make: (id: AgentId) => T): Record<AgentId, T> {
  return Object.fromEntries((Object.keys(AGENT_NAMES) as AgentId[]).map((id) => [id, make(id)])) as Record<AgentId, T>;
}

export function selectModel(models: Model[], previous?: AgentSelection): AgentSelection {
  const model = models.find((row) => row.value === previous?.model) ?? models.find((row) => row.default) ?? models[0];
  if (!model) return { model: '' };
  const effort =
    previous?.effort && (previous.effort === 'default' || model.efforts.includes(previous.effort))
      ? previous.effort
      : model.defaultEffort || 'default';
  const fastMode = previous?.model === model.value ? previous.fastMode : undefined;
  return { model: model.value, effort, fastMode: model.fast && (fastMode ?? !!model.defaultFastMode) };
}

export function agentDefinition(id: AgentId, models: Model[], selection: AgentSelection): AgentDef {
  const current = models.find((model) => model.value === selection.model);
  return {
    id,
    label: AGENT_NAMES[id],
    models,
    defaultModel: models.find((row) => row.default)?.value ?? models[0]?.value ?? '',
    efforts: current?.efforts.length
      ? [
          { value: 'default', label: '默认' },
          ...current.efforts.filter((value) => value !== 'default').map((value) => ({ value, label: value })),
        ]
      : [],
    supportsFastMode: !!current?.fast,
    permissionModes: AGENT_PERMISSION_MODES[id],
  };
}

export const PERMISSION_LABELS: Record<PermissionMode, string> = {
  ask: '请求批准',
  'accept-edits': '接受编辑',
  auto: '替我批准',
  'full-access': '完全访问',
};

export function permissionDescription(mode: PermissionMode, agent: AgentId): string {
  switch (mode) {
    case 'ask':
      return '在执行尚未获准的编辑或命令前询问';
    case 'accept-edits':
      return agent === 'claude' ? '批准文件编辑和文件命令，其余操作会询问' : '批准文件编辑，其余操作会询问';
    case 'auto':
      return '由智能体代你审核批准请求';
    case 'full-access':
      return agent === 'codex' ? '无需询问，可以编辑任何文件并使用网络' : '编辑文件或运行命令前无需询问';
  }
}

export const PROMPT_SUGGESTIONS = [
  '介绍这个项目的目录结构',
  '审查当前分支的修改',
  '帮我找出可能的缺陷',
  '为核心功能设计测试用例',
];
