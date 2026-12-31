import type { Automation, AutomationConfig, AutomationRun } from '../../../../mygo.ts';
import { isRemote } from '../../../shared/lib/remote-window.ts';

export const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const days = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
export const repeats = { hourly: '每小时', daily: '每天', weekdays: '工作日', weekly: '每周', custom: '自定义 cron' };
export type SchedulePicker = { preset: keyof typeof repeats; time: string; day: number; custom: string };
export type AutomationTemplate = {
  category: string;
  label: string;
  description: string;
  name: string;
  prompt: string;
  schedule: SchedulePicker;
  grace: number;
};
export const templates: AutomationTemplate[] = [
  {
    category: '仓库健康',
    label: '工作日仓库审计',
    description: '每个工作日检查依赖关系、失败的测试和有风险的开放变更',
    name: '工作日仓库审计',
    prompt:
      '检查存储库的运行状况，检查依赖项更新、失败的测试、lint/类型检查状态以及有风险的开放更改，总结调查结果并建议下一步行动',
    schedule: { preset: 'weekdays', time: '09:00', day: 1, custom: '' },
    grace: 720,
  },
  {
    category: '发布准备',
    label: '发布准备情况',
    description: '根据当前项目状态准备每周发布风险摘要',
    name: '发布就绪评审',
    prompt: '准备发布准备摘要，寻找阻碍因素、未合并的风险变更、缺少验证和文档空白，以简洁的发布/不发布建议结束',
    schedule: { preset: 'weekly', time: '14:00', day: 4, custom: '' },
    grace: 1440,
  },
  {
    category: '定期评审',
    label: '每日变更回顾',
    description: '扫描最近的工作并指出正确性、用户体验和测试覆盖率风险',
    name: '每日变更回顾',
    prompt: '查看此工作区中的最新更改，重点关注正确性风险、用户体验回归、缺失测试和后续任务，保持报告简短且具有可操作性',
    schedule: { preset: 'daily', time: '16:30', day: 1, custom: '' },
    grace: 180,
  },
  {
    category: '维护',
    label: '每小时排队检查',
    description: '查找卡住的工作、陈旧的生成文件以及失败的本地验证',
    name: '每小时维护检查',
    prompt: '检查是否有卡住的工作、过时的生成文件、失败的验证以及任何需要人工注意的内容，仅报告需处理的问题',
    schedule: { preset: 'hourly', time: '00:15', day: 1, custom: '' },
    grace: 30,
  },
];
const clock = (n: number) => String(n).padStart(2, '0');
export function pickerRule({ preset, time, day, custom }: SchedulePicker, cron = false) {
  if (preset === 'custom') return custom.trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !days[day]) return '';
  const h = Number(time.slice(0, 2)),
    m = Number(time.slice(3));
  if (cron)
    return [m, preset === 'hourly' ? '*' : h, '*', '*', preset === 'weekly' ? day : preset === 'weekdays' ? '1-5' : '*'].join(
      ' ',
    );
  if (preset === 'hourly') return `FREQ=HOURLY;BYMINUTE=${m}`;
  const freq = preset === 'daily' ? 'DAILY' : 'WEEKLY;BYDAY=' + (preset === 'weekly' ? days[day] : 'MO,TU,WE,TH,FR');
  return `FREQ=${freq};BYHOUR=${h};BYMINUTE=${m}`;
}

/** Only convert a lossless preset. A valid but unusual expression must survive an unrelated edit. */
export function rulePicker(rule: string): SchedulePicker {
  const custom: SchedulePicker = { preset: 'custom', custom: rule, time: '09:00', day: 1 };
  const match = /^FREQ=(HOURLY|DAILY|WEEKLY)(?:;BYDAY=([A-Z,]+))?(?:;BYHOUR=(\d+))?;BYMINUTE=(\d+)$/.exec(rule);
  if (!match) return custom;
  const day = days.indexOf(match[2] ?? '');
  const preset = match[1] === 'HOURLY' ? 'hourly' : match[1] === 'DAILY' ? 'daily' : day === -1 ? 'weekdays' : 'weekly';
  const candidate: SchedulePicker = {
    preset,
    time: clock(Number(match[3] ?? 0)) + ':' + clock(Number(match[4])),
    day: day < 0 ? 1 : day,
    custom: '',
  };
  return pickerRule(candidate) === rule ? candidate : custom;
}
export function scheduleLabel(rule: string) {
  const { preset, time, day } = rulePicker(rule);
  switch (preset) {
    case 'hourly':
      return '每小时 :' + time.slice(3);
    case 'weekly':
      return '每' + weekdays[day] + ' ' + time;
    case 'custom':
      return rule;
    default:
      return repeats[preset] + ' ' + time;
  }
}
export function initialAutomation(
  projectPath: string,
  workspacePath: string,
  agent: string,
  template?: AutomationTemplate,
): AutomationConfig {
  return {
    name: template?.name ?? '',
    prompt: template?.prompt ?? '',
    enabled: true,
    projectPath,
    workspacePath,
    workspaceMode: 'existing',
    baseBranch: '',
    setupHash: '',
    agent,
    model: '',
    extraAgentArgs: '',
    surface: 'chat',
    effort: '',
    fast: false,
    allowEdits: false,
    reuseSession: false,
    precheck: '',
    precheckTimeoutSeconds: 60,
    missedRunGraceMinutes: template?.grace ?? 720,
    rule: pickerRule(template?.schedule ?? { preset: 'weekdays', time: '09:00', day: 1, custom: '' }),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
}

export const statusLabels: Record<string, string> = {
  pending: '等待中',
  dispatching: '正在启动',
  dispatched: '运行中',
  completed: '已成功',
  dispatch_failed: '失败',
  skipped_precheck: '检查未通过',
  skipped_missed: '已错过',
  skipped_unavailable: '工作区或模型不可用',
  skipped_needs_interactive_auth: '等待人工确认',
  cancelled: '已取消',
};
export function runState(run: AutomationRun) {
  if (run.status === 'completed') return 'success';
  if (run.status === 'dispatch_failed') return 'failed';
  if (run.status === 'cancelled') return 'cancelled';
  if (run.status.startsWith('skipped_')) return 'skipped';
  return 'running';
}
export const runStates = {
  all: '全部状态',
  success: '成功',
  failed: '失败',
  running: '运行中',
  skipped: '已跳过',
  cancelled: '已取消',
};
export const groupLabels = { attention: '需要关注', active: '已启用', paused: '已暂停' };
export type TaskGroup = keyof typeof groupLabels;
export type TaskSort = { field: 'name' | 'lastRun'; asc: boolean } | null;
export type TaskFilter = {
  hosts: string[];
  enabled: 'all' | 'enabled' | 'paused';
  lastRun: 'all' | 'failed' | 'success' | 'never';
  agents: string[];
};
export const allTasks: TaskFilter = { hosts: [], enabled: 'all', lastRun: 'all', agents: [] };
export const queryTooLong = (query: string) => query.length > 2048 || new TextEncoder().encode(query).length > 2048;
export function matchesText(query: string, parts: string[]) {
  const q = query.trim().normalize('NFC').toLowerCase();
  if (!q) return true;
  return parts.some((part) => part.normalize('NFC').toLowerCase().includes(q));
}
/** A delayed scheduled run belongs to its scheduled slot, including across a restart. */
export const listedAt = (run: Pick<AutomationRun, 'rerunOf' | 'createdAt' | 'scheduledFor'>) =>
  run.rerunOf ? run.createdAt : run.scheduledFor || run.createdAt;
export function automationGroups(
  items: Automation[],
  runs: AutomationRun[],
  query: string,
  filter: TaskFilter,
  sort: TaskSort,
  unavailable: ReadonlySet<string>,
  host = { id: 'local', name: '' },
) {
  const last = new Map<string, AutomationRun>();
  for (const run of runs) {
    const current = last.get(run.automationId);
    if (!current || listedAt(run) > listedAt(current) || (listedAt(run) === listedAt(current) && run.number > current.number))
      last.set(run.automationId, run);
  }
  const lastTime = (item: Automation) => {
    const run = last.get(item.id);
    return run ? listedAt(run) : item.lastRunAt;
  };
  const groups: Record<TaskGroup, Automation[]> = { attention: [], active: [], paused: [] };
  if (queryTooLong(query)) query = '';
  if (filter.hosts.length && !filter.hosts.includes(host.id)) return { groups, last };
  for (const a of items) {
    const c = a.config,
      r = last.get(a.id);
    if (filter.enabled !== 'all' && (filter.enabled === 'enabled') !== c.enabled) continue;
    if (filter.lastRun !== 'all' && (r ? runState(r) : a.lastRunAt ? 'unknown' : 'never') !== filter.lastRun) continue;
    if (filter.agents.length && !filter.agents.includes(c.agent)) continue;
    if (
      !matchesText(query, [
        c.name,
        host.name,
        c.agent,
        c.projectPath,
        c.workspacePath,
        c.prompt,
        c.pluginPlan ? '插件动作 ' + c.pluginAction + ' ' + c.pluginPlan : '',
        c.buildPlan ? '流水线 构建 ' + c.buildPlan : '',
        c.baseBranch,
        scheduleLabel(c.rule),
        c.model,
      ])
    )
      continue;
    const issue =
      unavailable.has(a.id) ||
      (r && ['dispatch_failed', 'skipped_needs_interactive_auth', 'skipped_unavailable'].includes(r.status));
    groups[!c.enabled ? 'paused' : issue ? 'attention' : 'active'].push(a);
  }
  if (sort) {
    const names = new Intl.Collator('zh-CN', { sensitivity: 'base' });
    for (const group of Object.values(groups))
      group.sort((a, b) => {
        const compared = sort.field === 'name' ? names.compare(a.config.name, b.config.name) : lastTime(a) - lastTime(b);
        return compared * (sort.asc ? 1 : -1) || a.id.localeCompare(b.id);
      });
  }
  return { groups, last };
}
export function runStats(runs: Pick<AutomationRun, 'status' | 'rerunOf' | 'createdAt' | 'scheduledFor'>[], now: number) {
  const counts = { daySuccess: 0, dayFailed: 0, weekSuccess: 0, weekFailed: 0 };
  for (const r of runs) {
    const elapsed = now - listedAt(r);
    if (elapsed < 0 || elapsed > 7 * 86400000) continue;
    if (r.status === 'completed') {
      counts.weekSuccess++;
      if (elapsed <= 86400000) counts.daySuccess++;
    }
    if (r.status === 'dispatch_failed') {
      counts.weekFailed++;
      if (elapsed <= 86400000) counts.dayFailed++;
    }
  }
  return counts;
}
export const graceLabels: Record<number, string> = {
  0: '无宽限期',
  30: '30分钟',
  60: '1小时',
  180: '3小时',
  720: '12小时',
  1440: '24小时',
  2880: '48小时',
};
export const shortPath = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const shortTime = (ms: number) => (ms ? dateTime.format(ms) : '—');
export function fullTime(ms: number, zone?: string) {
  const instant = new Date(ms);
  try {
    const display = instant.toLocaleString('zh-CN', { hour12: false, ...(zone ? { timeZone: zone } : {}) });
    // An empty zone follows the scheduler, but the viewer only knows the absolute timestamp.
    return isRemote && zone === '' ? display + '（本地时间）' : display;
  } catch {
    // The Go time zone database can recognize names missing in the system WebView.
    return instant.toLocaleString('zh-CN', { hour12: false, timeZone: 'UTC' }) + ' UTC';
  }
}
const relativeFormatter = new Intl.RelativeTimeFormat('zh-CN', { style: 'narrow' });
export function relativeTime(ms: number, now: number) {
  if (!ms) return '从未运行';
  const delta = ms - now,
    abs = Math.abs(delta),
    sign = Math.sign(delta);
  if (abs < 60000) return '现在';
  const minutes = Math.round(abs / 60000);
  if (minutes < 60) return relativeFormatter.format(sign * minutes, 'minute');
  const hours = Math.round(abs / 3600000);
  if (hours < 24) return relativeFormatter.format(sign * hours, 'hour');
  return relativeFormatter.format(sign * Math.round(abs / 86400000), 'day');
}
export function nextRunTime(ms: number, now: number) {
  return ms && now - ms >= 60000 ? '已到期' : relativeTime(ms, now);
}
export function navigateIndex(key: string, index: number, count: number) {
  if (!count) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return Math.min(index + 1, count - 1);
  if (key === 'ArrowUp') return index < 0 ? count - 1 : Math.max(index - 1, 0);
  return index;
}
