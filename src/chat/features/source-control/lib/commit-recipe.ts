import type { CommitMessageRecipe } from '../../../../mygo.ts';

export const commitAgents = ['claude', 'codex', 'pi'] as const;
export type CommitAgent = (typeof commitAgents)[number];
export const isCommitAgent = (value: unknown): value is CommitAgent => commitAgents.some((agent) => agent === value);
export const defaultPrompt = '{basePrompt}';
export const defaultSaveTarget = 'global';
export type SaveTarget = 'global' | 'repo';

type LegacyRecipe = Partial<CommitMessageRecipe> & { model?: unknown; effort?: unknown };
function legacyArgs({ agent, model, effort }: LegacyRecipe) {
  // Preserve both of the old fields in the CLI argument editor. Explicit new
  // arguments (including an intentionally empty string) always take precedence.
  const quote = (value: string) => (/[\s\\"']/u.test(value) ? "'" + value.replaceAll("'", "'\"'\"'") + "'" : value);
  const args: string[] = [];
  if (typeof model === 'string' && model && model !== 'default') args.push('--model', quote(model));
  if (typeof effort === 'string' && effort && effort !== 'default') {
    if (agent === 'codex') args.push('-c', 'model_reasoning_effort=' + quote(effort));
    else args.push(agent === 'pi' ? '--thinking' : '--effort', quote(effort));
  }
  return args.join(' ');
}

export function readCommitRecipe(value: unknown): CommitMessageRecipe {
  const v: LegacyRecipe = value && typeof value === 'object' ? value : {};
  return {
    agent: isCommitAgent(v.agent) ? v.agent : '',
    agentArgs: typeof v.agentArgs === 'string' ? v.agentArgs : isCommitAgent(v.agent) ? legacyArgs(v) : '',
    prompt: typeof v.prompt === 'string' ? v.prompt : defaultPrompt,
  };
}

export const globalAIKey = 'work.source-control.ai';
export const repositoryAIKey = (path: string) => globalAIKey + ':' + path;

// An explicit “use default agent” choice follows the preferred agent even
// after that preference changes. A never-configured agent still needs setup.
export function readCommitSettings(value: unknown) {
  const v = value as { enabled?: boolean; recipe?: unknown; followDefault?: boolean } | null;
  return { enabled: v?.enabled !== false, recipe: readCommitRecipe(v?.recipe), followDefault: v?.followDefault === true };
}

export function readRepositoryAI(value: unknown) {
  const v = value as { enabled?: unknown; override?: unknown } | null;
  // Older versions saved the complete recipe directly at this same key.
  const recipe = readCommitRecipe(value);
  const override = typeof v?.override === 'boolean' ? v.override : !!recipe.agent;
  return {
    ...(override ? recipe : readCommitRecipe(null)),
    override,
    enabled: typeof v?.enabled === 'boolean' ? v.enabled : undefined,
  };
}

export function resolveCommitSettings(
  global: ReturnType<typeof readCommitSettings>,
  local: ReturnType<typeof readRepositoryAI>,
  preferred: string,
  available: readonly string[],
) {
  const { current, configured } = resolveCommitRecipe(
    local.override ? readCommitRecipe(local) : global.recipe,
    readCommitRecipe(null),
    preferred,
    available,
    local.override || global.followDefault,
  );
  return { current, configured, enabled: local.enabled ?? global.enabled };
}

export function sameCommitRecipe(a: CommitMessageRecipe, b: CommitMessageRecipe) {
  return a.agent === b.agent && a.agentArgs.trim() === b.agentArgs.trim() && a.prompt.trim() === b.prompt.trim();
}

export function resolveCommitRecipe(
  global: CommitMessageRecipe,
  local: CommitMessageRecipe,
  preferred: string,
  available: readonly string[],
  explicitDefault = false,
) {
  const choices = commitAgents.filter((agent) => available.includes(agent));
  const fallback =
    isCommitAgent(preferred) && (!choices.length || choices.includes(preferred)) ? preferred : (choices[0] ?? 'claude');
  const saved = local.agent ? local : global;
  const current = saved.agent ? saved : { ...saved, agent: fallback };
  // Falling back to the preferred agent must not skip the first-run dialog.
  const authored = explicitDefault || !!saved.agent || !!saved.agentArgs.trim() || saved.prompt.trim() !== defaultPrompt;
  const configured = authored && isCommitAgent(current.agent) && choices.includes(current.agent) && !!saved.prompt.trim();
  return { current, configured };
}

export function appendCommitVariable(prompt: string, name: string) {
  return prompt + (prompt && !prompt.endsWith('\n') ? ' ' : '') + '{' + name + '}';
}
