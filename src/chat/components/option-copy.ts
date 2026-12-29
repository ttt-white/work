import { sessionModels } from '@/chat/agent-registry';
import { AGENT_NAMES } from '@/chat/data';
import type { AgentDef, AgentId, AgentSelection, SessionOptionDescriptor, SessionOptionSelectChoice } from '@/chat/types';

const LEVELS: Record<string, string> = {
  default: '默认',
  none: '无',
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
  ultra: '超高',
  ultracode: 'Ultracode',
  persistent: '持久',
};

export function agentLabel(agent: AgentId): string {
  return AGENT_NAMES[agent];
}

export function choiceLabel(choice: SessionOptionSelectChoice, optionId?: string): string {
  if (optionId === 'effort') return LEVELS[choice.value] ?? choice.label;
  return choice.label;
}

export function choiceShortLabel(choice: SessionOptionSelectChoice, optionId?: string): string {
  return choice.shortLabel ?? choiceLabel(choice, optionId);
}

export function modelLabelOf(def: AgentDef, selection: AgentSelection): string {
  return (
    def.models.find((row) => row.value === selection.model)?.label ??
    (sessionModels(def.id) ? selection.model || 'CLI 默认模型' : '选择模型')
  );
}

export function optionsLabelOf(def: AgentDef, selection: AgentSelection) {
  const effort = def.efforts.find((choice) => choice.value === selection.effort);
  const effortFull = effort ? choiceLabel(effort, 'effort') : null;
  const labels = [
    selection.effort !== 'default' ? effortFull : null,
    def.supportsFastMode && selection.fastMode ? '快速' : null,
  ].filter(Boolean);
  return { pill: labels.join(' '), effortFull };
}

export function buildSnapshot(def: AgentDef, selection: AgentSelection): SessionOptionDescriptor[] {
  const descriptors: SessionOptionDescriptor[] = [];
  if (def.efforts.length)
    descriptors.push({
      id: 'effort',
      label: '推理强度',
      category: 'thought_level',
      transport: 'agent-session',
      settable: true,
      valueSource: 'reported',
      kind: { type: 'select', currentValue: selection.effort ?? 'default', choices: def.efforts },
    });
  if (def.supportsFastMode)
    descriptors.push({
      id: 'fastMode',
      label: '快速模式',
      category: 'speed',
      transport: 'agent-session',
      settable: true,
      valueSource: 'reported',
      kind: { type: 'boolean', currentValue: selection.fastMode ?? false },
    });
  return descriptors;
}
