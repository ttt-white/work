import definitions from '../../internal/backend/assets/data/agent_specs.json' with { type: 'json' };
import type { AgentId, PermissionMode } from './types.ts';

export const AGENT_SPECS = definitions.map((row) => ({
  ...row,
  id: row.id as AgentId,
  permissions: row.permissions as PermissionMode[],
}));
export function agentSpec(id: AgentId) {
  return AGENT_SPECS.find((row) => row.id === id);
}
export function supportsChat(id: AgentId) {
  return !!agentSpec(id) && agentSpec(id)?.modelDiscovery !== 'none';
}
export function sessionModels(id: AgentId) {
  return agentSpec(id)?.modelDiscovery === 'session';
}
export function terminalCommand(id: AgentId) {
  const spec = agentSpec(id);
  return [spec?.cli ?? (id === 'cursor' ? 'cursor-agent' : id), ...(spec?.terminalArgs ?? [])].join(' ');
}
