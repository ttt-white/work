import type { Model } from '../../../../mygo.ts';
import { AGENT_ORDER, selectModel } from '../../../data.ts';
import { sessionModels } from '../../../agent-registry.ts';
import type { AgentId, AgentSelection } from '../../../types.ts';

export type RuntimeModels = Partial<Record<AgentId, Model[]>>;

// Only a completed discovery can supersede a native session's menu. An empty
// global result can mean discovery is deferred to the next native session.
export function refreshRuntimeModels(
  runtime: RuntimeModels,
  catalog: Record<AgentId, Model[]>,
  unavailable: readonly string[],
): RuntimeModels {
  const refreshed = AGENT_ORDER.filter(
    (agent) => runtime[agent] && !unavailable.includes(agent) && (catalog[agent].length > 0 || !sessionModels(agent)),
  );
  if (!refreshed.length) return runtime;
  const next = { ...runtime };
  for (const agent of refreshed) delete next[agent];
  return next;
}

export function sessionModelSelection(models: Model[], current: string, previous: AgentSelection): AgentSelection {
  if (!models.length) return previous;
  if (models.some((model) => model.value === previous.model)) {
    // Other models may omit their effort metadata. Keep a valid next-turn
    // choice when the running turn reports its own current options.
    return previous.model === current ? selectModel(models, previous) : previous;
  }
  return selectModel(models, { model: current });
}
