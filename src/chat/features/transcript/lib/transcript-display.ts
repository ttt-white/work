import type { ChatMessage, ToolLine, ToolRun, TranscriptBlock } from '../../../types.ts';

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

function isTurnDetail(block: TranscriptBlock): block is Exclude<TranscriptBlock, { kind: 'text' }> {
  return block.kind === 'tool-run'
    ? block.run.lines.length > 0 || !!block.run.diffs?.length
    : block.kind === 'reasoning' && !!block.text.trim();
}

export function hasTurnDetails(message: ChatMessage) {
  return !!(
    message.toolRun?.lines.length ||
    message.toolRun?.diffs?.length ||
    message.reasoning?.trim() ||
    message.blocks?.some(isTurnDetail)
  );
}

/** Ordered calls and diffs can be missing independently. Fall back once for each. */
export function turnDetails(message: ChatMessage) {
  const blocks = message.blocks?.filter(isTurnDetail) ?? [];
  if (!blocks.length && message.reasoning?.trim()) blocks.push({ kind: 'reasoning', text: message.reasoning });
  const aggregate = message.toolRun;
  if (!aggregate?.lines.length && !aggregate?.diffs?.length) return blocks;
  let last = -1;
  let lines = aggregate.lines;
  let diffs = aggregate.diffs;
  blocks.forEach((block, i) => {
    if (block.kind !== 'tool-run') return;
    last = i;
    if (block.run.lines.length) lines = [];
    if (block.run.diffs?.length) diffs = undefined;
  });
  const block = blocks[last];
  if (block?.kind !== 'tool-run') {
    blocks.push({ kind: 'tool-run', run: aggregate });
  } else if (lines.length || diffs?.length) {
    const run = { ...block.run };
    if (lines.length) run.lines = lines;
    if (diffs?.length) run.diffs = diffs;
    blocks[last] = { kind: 'tool-run', run };
  }
  return blocks;
}

export function toolOutcome(line: ToolLine) {
  if (line.lifecycle === 'interrupted') return 'interrupted';
  if (line.lifecycle === 'failed' || line.isError) return 'failed';
  return line.lifecycle;
}

function turnTools(message: ChatMessage) {
  if (!message.blocks?.length) return message.toolRun?.lines ?? [];
  return turnDetails(message).flatMap((block) => (block.kind === 'tool-run' ? block.run.lines : []));
}

export function turnActivity(message: ChatMessage, agent: string) {
  const lines = turnTools(message);
  for (let i = lines.length - 1; i >= 0; i--) {
    const tool = lines[i];
    if (!tool || toolOutcome(tool) !== 'running') continue;
    const file = (tool.filePath || tool.detail)?.trim().split(/[\\/]/).at(-1) || '文件';
    if (tool.kind === 'edit') return '正在编辑 ' + file;
    if (tool.kind === 'read') return '正在读取 ' + file;
    if (tool.kind === 'run') return '正在运行命令';
    return '正在搜索';
  }
  if (message.streamingPhase === 'connecting' && !message.markdown && !message.reasoning && !lines.length)
    return '正在连接 ' + agent + '…';
  return !message.markdown ? '正在思考' : '正在回复';
}

export function turnStatus(message: ChatMessage) {
  const lines = turnTools(message);
  const failed = lines.filter((line) => toolOutcome(line) === 'failed').length;
  const interrupted = lines.filter((line) => toolOutcome(line) === 'interrupted').length;
  const outcome = message.failed ? '已失败' : message.stopped || interrupted ? '已中断' : '已完成';
  const duration = message.workedSeconds === undefined ? '' : ' · ' + formatDuration(message.workedSeconds);
  const count = lines.length && !failed && !interrupted ? ` · ${lines.length} 次工具调用` : '';
  const status =
    message.streaming || !(message.failed || message.stopped || duration || hasTurnDetails(message))
      ? ''
      : outcome + duration + count;
  return {
    status,
    failed,
    interrupted,
    failureLabel: failed ? ` · ${failed} 个工具失败` : '',
    interruptedLabel: interrupted ? ` · ${interrupted} 个工具中断` : '',
  };
}
