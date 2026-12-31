import type { ChatMessage, ToolRun } from '../../../types.ts';

export function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) {
    return time;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) {
    return `昨天 ${time}`;
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (total < 60) {
    return `${total} 秒`;
  }
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) {
    return `${minutes} 分 ${rest} 秒`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分 ${rest} 秒`;
}

const NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LINES = 8;
const NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LENGTH = 600;
const SKILL_BLOCK_PATTERN = /<skill\s+[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/skill>/i;

export function formatUserMessageForDisplay(markdown: string): { display: string; skillName: string | null } {
  const match = SKILL_BLOCK_PATTERN.exec(markdown);
  if (!match) {
    return { display: markdown, skillName: null };
  }
  const skillName = match[1]?.trim() || null;
  const skillBody = (match[2] ?? '').trim();
  const before = markdown.slice(0, match.index).trim();
  const after = markdown.slice(match.index + match[0].length).trim();
  const parts: string[] = [];
  if (before) parts.push(before);
  if (skillBody) parts.push(skillBody);
  if (after) parts.push(after);
  return {
    display: parts.join('\n\n') || markdown,
    skillName,
  };
}

export function shouldFoldUserMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.length > NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LENGTH) return true;
  let lines = 1;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed.charCodeAt(i) === 10) {
      lines += 1;
      if (lines > NATIVE_CHAT_USER_MESSAGE_MAX_UNFOLDED_LINES) return true;
    }
  }
  return false;
}

const SEARCH_TOOL_NAMES = new Set(['grep', 'rg', 'ripgrep', 'search', 'glob', 'find', 'find_files', 'ls', 'list_dir']);

/** Orca-aligned Chinese tool-run summary sentence (live vs settled). */
export function formatToolRunSummary(run: ToolRun, live: boolean): string {
  if (run.lines.length === 0) {
    return run.title;
  }
  let runCount = 0;
  let readCount = 0;
  let editCount = 0;
  let searchCount = 0;
  let genericToolCount = 0;
  let inspectionCount = 0;

  for (const line of run.lines) {
    if (line.callId?.startsWith('orchestration-inspect:')) {
      inspectionCount += 1;
    } else if (line.kind === 'run') {
      runCount += 1;
    } else if (line.kind === 'read') {
      readCount += 1;
    } else if (line.kind === 'edit') {
      editCount += 1;
    } else if (SEARCH_TOOL_NAMES.has(line.label.trim().toLowerCase())) {
      searchCount += 1;
    } else {
      genericToolCount += 1;
    }
  }

  const parts: string[] = [];
  if (inspectionCount > 0) parts.push(live ? '核对编排环境' : '已核对编排环境');
  if (runCount > 0) {
    parts.push(live ? `运行 ${runCount} 条命令` : `已运行 ${runCount} 条命令`);
  }
  if (readCount > 0) {
    parts.push(live ? `读取 ${readCount} 个文件` : `已读取 ${readCount} 个文件`);
  }
  if (editCount > 0) {
    parts.push(live ? `编辑 ${editCount} 个文件` : `已编辑 ${editCount} 个文件`);
  }
  if (searchCount > 0) {
    parts.push(live ? `搜索 ${searchCount} 次` : `已搜索 ${searchCount} 次`);
  }
  if (genericToolCount > 0) {
    parts.push(live ? `使用 ${genericToolCount} 个工具` : `已使用 ${genericToolCount} 个工具`);
  }
  if (parts.length === 0) {
    return run.title;
  }
  return live ? `正在${parts.join(' 和 ')}` : parts.join(' 和 ');
}

const LEADING_CD_RE =
  /^\s*cd[ \t]+(?:"(?:[^"\\]|\\\\|\\"(?!\s*(?:&&|;))|\\(?!["\\]))*\\?"|(?:[^\s;&|\\"']|"[^"]*"|'[^']*'|\\\S|\\ (?![\s;&|]))+(?:\\(?=\s|(?:;|&&)\s))?)\s*(?:&&|;|\n)\s*/;
const SETUP_LINE_RE = /^(?:#.*(?:\r?\n|$)|set(?:[ \t]+[-+]\w+(?:[ \t]+[a-z]+)?)+[ \t\r]*(?:&&|;|\n)|\\\r?\n)\s*/;
const RUNS_CODE_RE = /[`<>]|\$\(|^(?:[^"']|"[^"]*"|'[^']*')*\(/;
const LINE_CONTINUATION_RE = /[ \t]\\\r?\n[ \t]*/g;

/** Ported from Orca's native-chat-command-row.ts: first real command line without leading cd/set/comments. */
export function commandPreview(command: string) {
  const trimmed = command.trim();
  return trimmed.length > 400 ? trimmed.slice(0, 400) + '…' : trimmed;
}

export function firstRealCommandLine(script: string): string {
  const whole = script.trim();
  if (!whole) return '';
  let text = whole;
  for (;;) {
    const cd = LEADING_CD_RE.exec(text)?.[0];
    const skipped = cd && !RUNS_CODE_RE.test(cd) ? cd : SETUP_LINE_RE.exec(text)?.[0];
    if (!skipped) break;
    text = text.slice(skipped.length);
  }
  const [line, ...later] = (text || whole).replace(LINE_CONTINUATION_RE, ' ').split('\n');
  const first = (line ?? whole).replace(/\s+/g, ' ').trim();
  const compact = first.length > 400 ? `${first.slice(0, 400)}…` : first;
  return later.length > 0 ? `${compact} …` : compact;
}

export function turnStatus(message:ChatMessage){
  const worked = message.workedSeconds;
  const workedLabel = worked !== undefined ? formatDuration(worked) : null;
  return workedLabel
    ? message.failed
      ? `${workedLabel} 后失败`
      : message.stopped
        ? `${workedLabel} 后中断`
        : `工作了 ${workedLabel}`
    : null;
}
