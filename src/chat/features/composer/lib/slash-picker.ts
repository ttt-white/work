import type { AgentId } from '../../../types';
import type { SlashCatalog, SlashCommandItem, SlashSkillItem, TurnSkill } from '../../../../mygo';

export type SlashTrigger = { trigger: '/' | '$'; query: string; start: number; dispatchable: boolean; triggerKey: string };
export type PickedSkill = { agent: AgentId; name: string; token: string; path?: string | undefined; offset?: number };
export type SlashItem = {
  id: string;
  name: string;
  token: string;
  description: string;
  argumentHint: string;
  annotation: string;
  rank: number;
} & (
  | { kind: 'command'; aliases: readonly string[]; host: boolean }
  | { kind: 'skill'; displayName: string; scope: string; path?: string | undefined; unavailableReason: string }
);

const shellVariables = new Set('PATH HOME USER SHELL PWD TMPDIR TEMP TMP LANG TERM XDG_CONFIG_HOME'.split(' '));
const nameRun = /^[\p{L}\p{M}\p{N}_:-]*/u;
const asciiRun = /^[\w:-]*/;
const unsafe = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const unsafeAll = new RegExp(unsafe.source, 'gu');
const safeName = (value: string) => value.length > 0 && value.length <= 200 && !/\s/u.test(value) && !unsafe.test(value);
const clean = (value: string | undefined, limit = 240) =>
  (value ?? '')
    .replace(unsafeAll, '')
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, '');
const composed = (value: string) => value.toLowerCase().normalize('NFC');

export function slashTrigger(before: string, agent: AgentId): SlashTrigger | null {
  const slash = /^\/(\S*)$/.exec(before) ?? /\s\/(skill:\S*|[^\s/]*)$/.exec(before);
  const query = slash?.[1] ?? (agent === 'codex' ? /(?:^|\s)\$(\S*)$/.exec(before)?.[1] : undefined);
  if (query === undefined) return null;
  if (!slash && query) {
    const name = nameRun.exec(query)?.[0];
    if (!name || name === '_' || /^[-\d]/.test(name) || shellVariables.has(asciiRun.exec(query)?.[0] ?? '')) return null;
  }
  const trigger = slash ? '/' : '$';
  const start = before.length - query.length - 1;
  return { trigger, query, start, triggerKey: trigger + ':' + start, dispatchable: trigger === '/' && start === 0 };
}

export function completeSlash(draft: string, caret: number, trigger: SlashTrigger, item: SlashItem) {
  const names = [item.name, ...(item.kind === 'skill' ? [item.displayName] : item.aliases)].map(composed);
  const rest = trigger.query
    ? (item.id.startsWith('plugin:') ? [/^[\w.:-]*/] : [nameRun, asciiRun])
        .map((re) => re.exec(draft.slice(caret))?.[0] ?? '')
        .find((suffix) => names.some((name) => name.includes(composed(trigger.query + suffix))))
    : undefined;
  const end = caret + (rest?.length ?? 0);
  const tail = draft.slice(end + (draft[end] === ' ' ? 1 : 0));
  const before = draft.slice(0, trigger.start) + item.token + ' ';
  return { draft: before + tail, caret: before.length, tail };
}

function nameRank(value: string, query: string) {
  const name = composed(value);
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  let next = 0;
  for (const ch of name) {
    if (query.startsWith(ch, next)) next += ch.length;
    if (next === query.length) return 3;
  }
  return Infinity;
}

function matchRank(name: string, labels: readonly string[], description: string, query: string, allowDescription = true) {
  if (!query) return 0;
  let rank = nameRank(name, query);
  for (const label of labels) rank = Math.min(rank, nameRank(label, query) + 0.5);
  return !Number.isFinite(rank) && allowDescription && composed(description).includes(query) ? 4 : rank;
}

const orchestrationDescription = '编排多个智能体分工协作，确认计划后执行并汇总结果';

// A leading invocation uses Work's own guide. In a sentence the same token is
// still a reference to the provider's skill and keeps its original path.
export function orchestrationInvocation(text: string, agent: AgentId) {
  const match = /^(\/(?:skill:orchestration|orchestration|编排)|\$orchestration)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match || (match[1]!.startsWith('$') && agent !== 'codex')) return;
  return { command: match[1]!, message: match[2]?.trim() ?? '' };
}

export function draftSlashCommand(text: string, agent: AgentId, picks: readonly PickedSkill[], interrupt = false) {
  const match = /^(\s*)\/([a-z0-9.:-]+)(?:\s+([\s\S]*))?$/i.exec(text.trimEnd());
  if (!match) return;
  const [, indent = '', token = '', argument = ''] = match;
  const name = token.toLowerCase();
  // The outgoing prompt is trimmed. Keep /mcp local even when pasted with
  // whitespace or submitted with the shortcut that interrupts a running turn.
  if ((indent || interrupt) && name !== 'mcp') return;
  if (picks.some((pick) => pick.agent === agent && pick.token === '/' + token && (pick.offset ?? 0) === indent.length)) return;
  return { name, argument };
}

type MenuCommand = SlashCommandItem & { host?: boolean; ownRow?: boolean; label?: string };
// Only actions implemented by the structured chat belong here. Everything
// else (including extensions and prompt templates) must come from the agent.
export function sessionCommands(agent: AgentId): MenuCommand[] {
  const commands: MenuCommand[] = [];
  const add = (name: string, description: string, label: string, ownRow = false, argumentHint = '') => {
    commands.push({ name, description, label, host: true, ownRow, argumentHint });
  };
  add('fork', '从最新回复为此聊天创建分支', '从最新回复为此聊天创建分支', true);
  if (agent === 'claude' || agent === 'codex' || agent === 'opencode') add('plan', 'Switch to Plan mode', '切换到计划模式', true);
  if (agent === 'codex' || agent === 'opencode') add('default', 'Switch to Build mode', '切换到构建模式', true);
  // The composer owns this panel even when Pi reports an extension named mcp.
  add('mcp', 'Manage MCP servers', '管理 MCP 服务器', true);
  if (agent === 'codex' || agent === 'antigravity') add('new', 'Start a new chat', '开始新聊天', true);
  add('orchestration', orchestrationDescription, orchestrationDescription, true, '[目标]');
  add('model', 'Choose the model', '选择模型');
  add('effort', 'Choose reasoning effort', '选择推理强度');
  add('clear', 'Clear conversation context', '清除对话上下文');
  if (agent !== 'cursor')
    add(
      'compact',
      'Compact conversation context',
      '压缩对话上下文',
      false,
      agent === 'pi' || agent === 'claude' ? '[instructions]' : '',
    );
  if (agent === 'codex') commands.push({ name: 'goal', description: 'Set or view the goal', label: '设置或查看目标' });
  commands.push({
    name: 'resume',
    description: '打开智能体会话历史',
    argumentHint: '[搜索]',
    aliases: ['sessions'],
    host: true,
    ownRow: true,
  });
  return commands;
}

function scopeOrder(scope: string) {
  switch (scope) {
    case 'repo':
      return 0;
    case 'home':
      return 1;
    case 'bundled':
      return 2;
    case 'plugin':
      return 3;
    default:
      return 4;
  }
}
export function scopeLabel(scope: string) {
  switch (scope) {
    case 'repo':
      return '项目';
    case 'home':
      return '个人';
    case 'bundled':
      return '内置';
    case 'plugin':
      return '插件';
    default:
      return '';
  }
}
const byName = new Intl.Collator(undefined, { sensitivity: 'base' });
type MergedSkill = SlashSkillItem & { count: number; annotation: string };
function mergeSkills(agent: AgentId, rows: SlashSkillItem[], leading: boolean) {
  const count = new Map<string, number>();
  const seen = new Set<string>();
  const groups = new Map<string, MergedSkill>();
  for (const row of rows) {
    if (!safeName(row.name) || (!leading && row.mcp)) continue;
    if (row.path && seen.has(row.path)) continue;
    if (row.path) seen.add(row.path);
    const name = agent === 'pi' && !row.name.startsWith('skill:') ? 'skill:' + row.name : row.name;
    const located = row.reported && row.path;
    const key = located ? 'path:' + row.path : 'name:' + name;
    const prev = groups.get(key);
    if (prev) {
      prev.count++;
      if (scopeOrder(prev.scope) <= scopeOrder(row.scope)) continue;
    } else count.set(name, (count.get(name) ?? 0) + 1);
    groups.set(key, { ...row, name, count: prev?.count ?? 1, annotation: '' });
  }
  const skills = [...groups.values()];
  for (const row of skills) {
    if (row.reported && row.path && (count.get(row.name) ?? 0) > 1) row.annotation = clean(row.path, 4096);
    else if (row.count > 1) row.annotation = row.count + ' 个来源 - 由智能体解析';
  }
  return skills.sort((a, b) => scopeOrder(a.scope) - scopeOrder(b.scope) || byName.compare(a.name, b.name));
}

function limitedSkills(rows: Extract<SlashItem, { kind: 'skill' }>[], query: string) {
  const max = 500;
  if (query || rows.length <= max) return rows.slice(0, max);
  const queues = new Map<string, SlashItem[]>();
  for (const row of rows) {
    const queue = queues.get(row.scope) ?? [];
    queue.push(row);
    queues.set(row.scope, queue);
  }
  const keep = new Set<SlashItem>();
  for (let index = 0; keep.size < max; index++) {
    for (const queue of queues.values()) {
      const row = queue[index];
      if (row) keep.add(row);
      if (keep.size === max) break;
    }
  }
  return rows.filter((row) => keep.has(row));
}

export function slashItems(
  agent: AgentId,
  trigger: SlashTrigger,
  catalog?: SlashCatalog,
  runtime?: SlashCatalog | null,
): SlashItem[] {
  const query = composed(trigger.query);
  const report = catalog?.agent === agent ? catalog : undefined;
  // A retained CLI session can be the only source for its commands. Keep
  // disk skills, but let reported names and even an empty live menu win.
  const live = runtime?.agent === agent ? runtime : undefined;
  const liveNames = new Set(live?.skills.map((skill) => skill.name));
  const local = report?.skills ?? [];
  const builtInSkill = trigger.start === 0 && (trigger.trigger === '$' ? agent === 'codex' : query.startsWith('skill:'));
  const alias = trigger.trigger === '$' ? 'orchestration' : 'skill:orchestration';
  const reservedForPlan = (name: string) =>
    (builtInSkill && composed(name) === alias) || (trigger.trigger === '/' &&
    (composed(name) === 'orchestration' || (trigger.start === 0 && composed(name) === 'skill:orchestration')));
  const skills = mergeSkills(
    agent,
    live ? [...live.skills, ...local.filter((skill) => !skill.reported && !liveNames.has(skill.name))] : local,
    trigger.start === 0,
  ).filter((skill) => !reservedForPlan(skill.name));
  const names = new Set(skills.map((skill) => skill.name));
  const shared = agent !== 'codex';
  const commands = sessionCommands(agent);
  const resume = commands.pop()!;
  const reserved = new Set(commands.map((command) => command.name));
  for (const command of live?.commands ?? report?.commands ?? []) {
    if (!safeName(command.name) || reserved.has(command.name) || reservedForPlan(command.name)) continue;
    if (command.name.toLowerCase() === 'mcp') continue;
    reserved.add(command.name);
    commands.push(command.name === 'resume' ? resume : command);
  }
  if (!reserved.has('resume')) commands.push(resume);
  const hidden = new Set<string>();
  const details = new Map<string, SlashCommandItem>();
  const commandRows: SlashItem[] = [];
  const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();
  for (const c of commands) {
    const collision = shared && names.has(c.name) && !c.ownRow;
    if (
      collision &&
      !c.host &&
      (c.kindUnspecified ||
        ((agent === 'opencode' || agent === 'antigravity') &&
          skills.some((s) => s.name === c.name && normalized(s.description) === normalized(c.description))))
    ) {
      details.set(c.name, c);
      continue;
    }
    if (collision) hidden.add(c.name);
    if (trigger.trigger === '$') continue;
    const aliases = (c.aliases ?? []).filter(safeName);
    const rank = matchRank(c.name, aliases, clean(c.description), query);
    if (!Number.isFinite(rank)) continue;
    commandRows.push({
      kind: 'command',
      id: 'command:' + c.name,
      token: '/' + c.name,
      name: c.name,
      aliases,
      description: clean(c.label ?? c.description),
      argumentHint: clean(c.argumentHint, 80),
      host: !!c.host,
      rank,
      annotation: collision ? '也是技能名称 - 由智能体决定' : '',
    });
  }
  const skillRows: Extract<SlashItem, { kind: 'skill' }>[] = [];
  if (builtInSkill && alias.startsWith(query)) {
    skillRows.push({kind:'skill',id:'builtin:orchestration',name:alias,token:trigger.trigger+alias,displayName:'',scope:'bundled',
      argumentHint:'[目标]',description:orchestrationDescription,annotation:'',unavailableReason:'',rank:nameRank(alias,query)});
  }
  for (const skill of skills) {
    if (hidden.has(skill.name)) continue;
    const detail = details.get(skill.name);
    const label = clean(skill.displayName, 120).trim();
    const displayName = label !== skill.name ? label : '';
    const description = clean(detail?.description || skill.description);
    const rank = matchRank(skill.name, displayName ? [displayName] : [], description, query, trigger.trigger === '/');
    if (!Number.isFinite(rank)) continue;
    const path = skill.reported ? skill.path : undefined;
    skillRows.push({
      kind: 'skill',
      id: 'skill:' + (path || skill.name),
      token: (shared ? '/' : '$') + skill.name,
      name: skill.name,
      displayName,
      scope: skill.scope,
      path,
      argumentHint: clean(detail?.argumentHint || skill.argumentHint, 80),
      description,
      rank,
      annotation: skill.annotation,
      unavailableReason: clean(skill.unavailableReason),
    });
  }
  commandRows.sort((a, b) => a.rank - b.rank);
  skillRows.sort((a, b) => Number(!!a.unavailableReason) - Number(!!b.unavailableReason) || a.rank - b.rank);
  return [...commandRows.slice(0, 50), ...limitedSkills(skillRows, query)];
}

export function preferredIndex(rows: readonly SlashItem[]) {
  let best = Infinity,
    index = 0;
  rows.forEach((row, i) => {
    if (row.rank < best && !(row.kind === 'skill' && row.unavailableReason)) {
      best = row.rank;
      index = i;
    }
  });
  return index;
}

// Shift the recorded positions when trimming a draft or adding queue headers. Older messages
// only carry tokens, so retain their original boundary checks when no position is available.
export function retainedPicks(draft: string, picks: readonly PickedSkill[], shift = 0): PickedSkill[] {
  const shifted = shift
    ? picks.map((pick) => (pick.offset === undefined ? pick : { ...pick, offset: pick.offset + shift }))
    : picks;
  return shifted.filter(({ token, offset }) => {
    if (!token) return false;
    if (offset !== undefined) return offset >= 0 && draft.startsWith(token, offset);
    for (let at = draft.indexOf(token); at !== -1; at = draft.indexOf(token, at + 1)) {
      if (
        (token.startsWith('$') || at === 0 || /\s/u.test(draft.charAt(at - 1))) &&
        !/[\w:-]/u.test(draft.charAt(at + token.length))
      )
        return true;
    }
    return false;
  });
}
export function turnSkills(draft: string, picks: readonly PickedSkill[]): TurnSkill[] {
  const refs = new Map<string, TurnSkill>();
  for (const { agent, name, path } of retainedPicks(draft, picks)) if (agent === 'codex' && path) refs.set(path, { name, path });
  return [...refs.values()];
}
