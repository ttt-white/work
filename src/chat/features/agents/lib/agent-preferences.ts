import { sessionModels, supportsChat, terminalCommand } from '../../../agent-registry.ts';
import type { AgentCLI, Model } from '../../../../mygo.ts';
import { AGENT_ORDER, AGENT_PERMISSION_MODES, chatPermissionMode, perAgent, PERMISSION_LABELS, selectModel } from '../../../data.ts';
import type { AgentId, AgentSelection, PermissionMode } from '../../../types.ts';

export type AgentSurface = 'chat' | 'terminal';
export type AgentOverride = {
  enabled: boolean;
  surface: AgentSurface | '';
  permission: PermissionMode | '';
  model: string;
  args: string;
};
export type AgentPreferences = {
  surface: AgentSurface;
  permission: PermissionMode;
  checkUpdates: boolean;
  overrides: Record<AgentId, AgentOverride>;
};

export function readAgentPreferences(value: unknown): AgentPreferences {
  const prefs = value as Partial<AgentPreferences> | null;
  // Only new preferences get full access. Invalid saved modes still fall back to asking.
  const { permission = 'full-access' } = prefs ?? {};
  const overrides = perAgent<AgentOverride>((id) => {
    const row = prefs?.overrides?.[id];
    return {
      enabled: AGENT_ORDER.includes(id) && row?.enabled !== false,
      surface: row?.surface === 'chat' || row?.surface === 'terminal' ? row.surface : '',
      // Only an absent override inherits the global choice. A retired or
      // unsupported selection must not inherit a more permissive default.
      permission:
        row?.permission !== undefined && row.permission !== '' && AGENT_PERMISSION_MODES[id].length > 1
          ? chatPermissionMode(id, row.permission)
          : '',
      model: typeof row?.model === 'string' ? row.model : '',
      args: typeof row?.args === 'string' && !/[\r\n\0]/.test(row.args) && !row.args.includes('\x1b') ? row.args : '',
    };
  });
  if (!AGENT_ORDER.some((id) => overrides[id].enabled)) overrides.pi.enabled = true;
  return {
    surface: prefs?.surface === 'terminal' ? 'terminal' : 'chat',
    permission: typeof permission === 'string' && Object.hasOwn(PERMISSION_LABELS, permission) ? permission : 'ask',
    checkUpdates: prefs?.checkUpdates !== false,
    overrides,
  };
}

export function agentSurface(prefs: AgentPreferences, id: AgentId) {
  return supportsChat(id) ? prefs.overrides[id].surface || prefs.surface : 'terminal';
}
export function agentPermission(prefs: AgentPreferences, id: AgentId) {
  return chatPermissionMode(id, prefs.overrides[id].permission || prefs.permission);
}
export function newAgentSelection(prefs: AgentPreferences, id: AgentId, models: Model[], last?: AgentSelection) {
  const model = prefs.overrides[id].model;
  if (!models.length && sessionModels(id)) return model ? { model } : (last ?? { model: '' });
  return selectModel(models, model && model !== last?.model ? { model } : last);
}

// Prefer a usable model for chat. A signed-out CLI can still open a terminal.
export function launchAgents(prefs: AgentPreferences, available: AgentId[], rows: AgentCLI[]) {
  return AGENT_ORDER.filter((id) => {
    const row = rows.find((entry) => entry.agent === id);
    if (!prefs.overrides[id].enabled) return false;
    return agentSurface(prefs, id) === 'terminal' ? !!row?.path : available.includes(id);
  });
}

const cliFlags: Partial<Record<AgentId, Partial<Record<PermissionMode, string>>>> = {
  claude: {
    ask: '--permission-mode default',
    'accept-edits': '--permission-mode acceptEdits',
    auto: '--permission-mode auto',
    'full-access': '--dangerously-skip-permissions',
  },
  codex: {
    ask: '-a on-request -s read-only -c approvals_reviewer=user',
    auto: '--approve-for-me',
    'full-access': '--dangerously-bypass-approvals-and-sandbox',
  },
  antigravity: { auto: '--mode auto', 'full-access': '--dangerously-skip-permissions' },
};
export function terminalAgentArgs(prefs: AgentPreferences, id: AgentId) {
  return [prefs.overrides[id].args.trim(), cliFlags[id]?.[agentPermission(prefs, id)]].filter(Boolean).join(' ');
}
export function agentCommandPreview(prefs: AgentPreferences, id: AgentId) {
  return [terminalCommand(id), terminalAgentArgs(prefs, id)].filter(Boolean).join(' ');
}
