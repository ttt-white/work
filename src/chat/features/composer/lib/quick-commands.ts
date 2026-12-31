import type { AgentId, QuickCommand } from '../../../types.ts';

export function quickCommandSize(action: QuickCommand['action'], body: string) {
  return action === 'terminal-command'
    ? { used: body.length, max: 4000, unit: '字符' }
    : { used: new TextEncoder().encode(JSON.stringify([{ type: 'text', text: body }])).length, max: 256 * 1024, unit: '字节' };
}

// Only an explicitly authored terminal action may be executed. Older versions
// saved chat templates as { title, command } and allowed a missing scope path.
export function readQuickCommands(raw: unknown, agents: readonly AgentId[]): QuickCommand[] {
  if (!Array.isArray(raw)) return [];
  const result: QuickCommand[] = [];
  const ids = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, title, command, scope, workspacePath, action, appendEnter, agent } = entry;
    if (
      typeof id !== 'string' ||
      !id ||
      ids.has(id) ||
      typeof title !== 'string' ||
      !title.trim() ||
      typeof command !== 'string' ||
      !command.trim() ||
      (scope !== 'workspace' && scope !== 'global')
    )
      continue;
    const base = {
      id,
      title,
      command,
      scope,
      ...(scope === 'workspace' && typeof workspacePath === 'string' && workspacePath ? { workspacePath } : {}),
    };
    if (action === 'draft' || action === undefined) result.push({ ...base, action: 'draft' });
    else {
      if (scope === 'workspace' && !base.workspacePath) continue;
      const { used, max } = quickCommandSize(action, command);
      if (used > max || title.length > 80) continue;
      if (action === 'terminal-command' && typeof appendEnter === 'boolean' && !unsafeTerminalInput(command)) {
        result.push({ ...base, action, appendEnter });
      } else if (action === 'agent-prompt' && agents.includes(agent)) result.push({ ...base, action, agent });
      else continue;
    }
    ids.add(id);
  }
  return result;
}

export function unsafeTerminalInput(command: string) {
  return Array.from(command).some((char) => {
    const code = char.charCodeAt(0);
    return (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159);
  });
}

// One shell list keeps a foreground command from consuming later lines on stdin.
export function terminalCommandLine(body: string) {
  if (!/[\r\n]/.test(body)) return body.trimEnd();
  return body
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('; ');
}

// Only arm a fresh, plain interactive shell. A tab reattachment or manual
// input must never turn into another execution of the saved command.
export function startShellCommand(ready: () => boolean, write: () => Promise<void>, skipped: () => void) {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    done = true;
    clearTimeout(timer);
    clearTimeout(deadline);
  };
  const interrupt = () => {
    if (done) return;
    cancel();
    skipped();
  };
  const deadline = setTimeout(interrupt, 8000);
  const rendered = () => {
    if (done) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (done || !ready()) return;
      cancel();
      void write().catch(skipped);
    }, 120);
  };
  return { rendered, cancel, interrupt };
}

export function quickCommandMatches(cmd: QuickCommand, workspace: string, project: string) {
  return cmd.scope === 'global' || (!!cmd.workspacePath && (cmd.workspacePath === workspace || cmd.workspacePath === project));
}

const bodies = new WeakMap<QuickCommand, string>();
const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/gu, ' ');
export function searchQuickCommands(commands: QuickCommand[], raw: string) {
  if (raw.length > 2048 || new TextEncoder().encode(raw).length > 2048) return [];
  const query = normalize(raw);
  if (!query) return commands;
  const score = (text: string, base: number) => {
    if (text === query) return base;
    if (text.startsWith(query)) return base + 50;
    const word = text.indexOf(' ' + query);
    if (word !== -1) return base + 100 + word;
    const pos = text.indexOf(query);
    return pos < 0 ? Infinity : base + 200 + pos;
  };
  return commands
    .map((item) => {
      let rank = score(normalize(item.title), 0);
      if (rank > 200 && item.action === 'agent-prompt') rank = Math.min(rank, score(item.agent, 200));
      if (rank > 400) {
        const body = bodies.get(item) ?? normalize(item.command);
        bodies.set(item, body);
        rank = Math.min(rank, score(body, 400));
      }
      return { item, rank };
    })
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}
