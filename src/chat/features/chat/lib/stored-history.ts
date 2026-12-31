import { AGENT_NAMES } from '../../../data.ts';
import type {
  AgentId,
  AgentSelection,
  Attachment,
  ChatMessage,
  HarnessSwitchInfo,
  ReplyQuote,
  ToolDiffFile,
  ToolLine,
  ToolRun,
  TranscriptBlock,
} from '../../../types.ts';
import type { PickedSkill } from '../../composer/lib/slash-picker.ts';
import { interruptRunningTools } from '../../transcript/lib/tool-run-lifecycle.ts';

// JSON provides no guarantees about nested values, even in an otherwise valid message.
function record<T extends object>(value: unknown): value is Partial<Record<keyof T, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const list = (value: unknown): value is unknown[] => Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const optionalText = (value: unknown) => value === undefined || text(value);
const agent = (value: unknown): value is AgentId => text(value) && Object.hasOwn(AGENT_NAMES, value);
const strings = (value: unknown) => value === undefined || (list(value) && value.every(text));
const oneOf = (value: unknown, choices: readonly string[]) => text(value) && choices.includes(value);

function validLine(line: unknown): line is ToolLine {
  return (
    record<ToolLine>(line) &&
    text(line.label) &&
    oneOf(line.kind, ['read', 'edit', 'run', 'search']) &&
    [line.detail, line.command, line.output, line.filePath, line.callId].every(optionalText) &&
    (line.lifecycle === undefined || oneOf(line.lifecycle, ['running', 'completed', 'failed', 'interrupted'])) &&
    (line.isError === undefined || typeof line.isError === 'boolean') &&
    strings(line.images)
  );
}

function validDiff(diff: unknown): diff is ToolDiffFile {
  return (
    record<ToolDiffFile>(diff) &&
    text(diff.path) &&
    optionalText(diff.oldPath) &&
    strings(diff.lines) &&
    oneOf(diff.changeKind, ['added', 'modified', 'deleted']) &&
    Number.isFinite(diff.added) &&
    Number.isFinite(diff.removed)
  );
}

function validRun(run: unknown): run is ToolRun {
  return (
    record<ToolRun>(run) &&
    text(run.title) &&
    list(run.lines) &&
    run.lines.every(validLine) &&
    (run.diffs === undefined || (list(run.diffs) && run.diffs.every(validDiff)))
  );
}

function validBlock(block: unknown): block is TranscriptBlock {
  if (!record<TranscriptBlock>(block)) return false;
  if (block.kind === 'tool-run') return 'run' in block && validRun(block.run);
  return (block.kind === 'text' || block.kind === 'reasoning') && 'text' in block && text(block.text);
}

function validSwitch(info: unknown): info is HarnessSwitchInfo {
  return (
    record<HarnessSwitchInfo>(info) &&
    agent(info.fromAgent) &&
    agent(info.toAgent) &&
    text(info.fromModelLabel) &&
    text(info.toModelLabel) &&
    optionalText(info.fromModel) &&
    optionalText(info.toModel) &&
    (info.via === undefined || info.via === 'composer' || info.via === 'cli')
  );
}

function validQuote(quote: unknown): quote is ReplyQuote {
  return (
    record<ReplyQuote>(quote) &&
    text(quote.excerpt) &&
    (quote.label === null || text(quote.label)) &&
    optionalText(quote.messageId) &&
    (quote.author === 'user' || quote.author === 'agent')
  );
}

function validFile(file: unknown): file is Attachment {
  return (
    record<Attachment>(file) &&
    text(file.id) &&
    text(file.name) &&
    text(file.dataUrl) &&
    optionalText(file.text) &&
    (file.kind === 'file' || file.kind === 'image')
  );
}

function validSkill(skill: unknown): skill is PickedSkill {
  return (
    record<PickedSkill>(skill) &&
    agent(skill.agent) &&
    text(skill.name) &&
    text(skill.token) &&
    optionalText(skill.path) &&
    (skill.offset === undefined || Number.isInteger(skill.offset))
  );
}

// Restore readable text even when an optional attachment or tool result is damaged.
// Nothing here rewrites the original cache.
function readMessage(row: unknown, transfer: boolean): ChatMessage | undefined {
  if (!record<ChatMessage>(row)) return;
  const { id, role, markdown, timestamp, harnessSwitch, replyQuote, images, pickedSkills, blocks } = row;
  if (!text(id) || !id || (role !== 'user' && role !== 'assistant') || !text(markdown)) return;
  if (typeof timestamp !== 'number' || !Number.isFinite(new Date(timestamp).getTime())) return;
  const message: ChatMessage = { id, role, markdown, timestamp };
  if (typeof row.changeTurn === 'number' && Number.isSafeInteger(row.changeTurn) && row.changeTurn > 0)
    message.changeTurn = row.changeTurn;
  if (agent(row.agent)) message.agent = row.agent;
  if (row.kind === 'message') message.kind = row.kind;
  for (const field of ['reasoning', 'sourceWorkspacePath', 'model', 'modelLabel'] as const) {
    if (text(row[field])) message[field] = row[field];
  }
  if (row.kind === 'harness-switch') {
    if (!validSwitch(harnessSwitch)) return;
    message.kind = row.kind;
    message.harnessSwitch = harnessSwitch;
  }
  if (validQuote(replyQuote)) message.replyQuote = replyQuote;
  if (list(images)) message.images = images.filter(validFile);
  if (list(pickedSkills)) message.pickedSkills = pickedSkills.filter(validSkill);
  if (validRun(row.toolRun)) message.toolRun = row.toolRun;
  if (list(blocks) && blocks.every(validBlock)) message.blocks = blocks;
  // A partial recovery is useful for local display, but accepting a partial
  // transfer would let the other window discard the only complete copy.
  if (
    transfer &&
    (row.streaming === true ||
      (images !== undefined && (!list(images) || message.images?.length !== images.length)) ||
      (pickedSkills !== undefined && (!list(pickedSkills) || message.pickedSkills?.length !== pickedSkills.length)) ||
      (blocks !== undefined && !message.blocks) ||
      (row.toolRun !== undefined && !message.toolRun) ||
      (replyQuote !== undefined && !message.replyQuote) ||
      !optionalText(row.reasoning) ||
      !optionalText(row.sourceWorkspacePath))
  )
    return;
  // A serialized transcript owns no live request. Never leave its composer locked.
  if (row.streaming === true || row.stopped === true) {
    message.stopped = true;
    if (message.toolRun) message.toolRun = interruptRunningTools(message.toolRun);
    if (message.blocks)
      message.blocks = message.blocks.map((block) =>
        block.kind === 'tool-run' ? { ...block, run: interruptRunningTools(block.run) } : block,
      );
  }
  if (row.failed === true) message.failed = true;
  if (typeof row.workedSeconds === 'number' && Number.isFinite(row.workedSeconds)) message.workedSeconds = row.workedSeconds;
  return message;
}

export function readStoredHistory(value: unknown, start: unknown, transfer = false) {
  const messages: ChatMessage[] = [];
  const ids = new Set<string>();
  const boundary = typeof start === 'number' && Number.isSafeInteger(start) ? start : 0;
  let historyStart = 0;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const message = readMessage(item, transfer);
      if (!message || ids.has(message.id)) continue;
      ids.add(message.id);
      messages.push(message);
      if (index < boundary) historyStart++;
    }
  }
  return { messages, historyStart };
}

export function readStoredSelections(value: unknown) {
  const result: Partial<Record<AgentId, AgentSelection>> = {};
  if (!value || typeof value !== 'object') return result;
  for (const [key, row] of Object.entries(value)) {
    if (!agent(key) || !record<AgentSelection>(row) || !text(row.model)) continue;
    result[key] = {
      model: row.model,
      ...(text(row.effort) ? { effort: row.effort } : {}),
      ...(text(row.serviceTier) ? { serviceTier: row.serviceTier } : {}),
      ...(typeof row.fastMode === 'boolean' ? { fastMode: row.fastMode } : {}),
    };
  }
  return result;
}
