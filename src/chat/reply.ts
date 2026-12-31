import type { AgentSessionRef, AgentSessionModels } from '@/mygo';
import { PluginService } from '../mygo';
import { isRemote } from './shared/lib/remote-window';
import { resumeRemoteTurn, sendRemoteTurn } from './service';
import { turnContent } from '@/chat/features/chat/lib/turn-content';
import { turnSkills } from '@/chat/features/composer/lib/slash-picker';
import { Channel } from 'mygo-runtime';
import type { Attachment, ChatMessage, QueuedMessage, ToolDiffFile, ToolLine } from '@/chat/types';
import {
  AppService,
  type CodexResume,
  type OrchestrationDiscussion,
  type SlashCatalog,
  type TurnApproval,
  type TurnRequest,
  type TurnUpdate,
  type Workspace,
  type WorkspaceFileScope,
} from '@/mygo';
import { fileName } from './features/files/lib/workspace-files';

export async function readDroppedImages(
  scope: WorkspaceFileScope,
  images: { path: string; version: string }[],
  count: number,
): Promise<Attachment[]> {
  if (images.length + count > 6) throw new Error('每条消息最多添加 6 个附件');
  return Promise.all(
    images.map(async ({ path, version }) => {
      const doc = await AppService.readWorkspaceDragImage(scope, path, version);
      return { id: crypto.randomUUID(), name: fileName(path), dataUrl: doc.content, kind: 'image' as const };
    }),
  );
}
import { codexSeedHistory } from '@/chat/features/chat/lib/codex-conversation';

export async function readAttachments(files: File[], count: number): Promise<Attachment[]> {
  if (files.length + count > 6) throw new Error('每条消息最多添加 6 个附件');
  return Promise.all(
    files.map(async (file): Promise<Attachment> => {
      const { name } = file;
      const id = crypto.randomUUID();
      if (file.size > 8 * 1024 * 1024) throw new Error(`「${name}」超过 8 MB`);
      if (/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error(`无法读取「${name}」`));
          reader.readAsDataURL(file);
        });
        return { id, name, dataUrl, kind: 'image' };
      }
      if (file.size > 1024 * 1024) throw new Error('文本附件不能超过 1 MB');
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        if (text.includes('\0')) throw new Error();
        return { id, name, kind: 'file', text, dataUrl: '' };
      } catch {
        throw new Error(`「${name}」不是可读取的图片或 UTF-8 文本文件`);
      }
    }),
  );
}

const REASONING_PREFIX = '\x1eREASONING:';
const TOOL_PREFIX = '\x1eTOOL:';
const CODEX_WARNING_PREFIX = '\x1eCODEX_WARNING:';

export type StreamedToolUpdate = {
  line: ToolLine;
  diff?: ToolDiffFile;
};

function parseToolChunk(raw: string): StreamedToolUpdate | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const r = parsed as Record<string, unknown>;
    const kind = r['kind'];
    const label = r['label'];
    if ((kind !== 'read' && kind !== 'edit' && kind !== 'run' && kind !== 'search') || typeof label !== 'string' || !label) {
      return null;
    }
    const line: ToolLine = { kind, label };
    const { callId, detail, output, state, filePath } = r;
    if (typeof filePath === 'string' && filePath) line.filePath = filePath;
    if (typeof callId === 'string' && callId) line.callId = callId;
    if (typeof detail === 'string' && detail) line.detail = detail;
    if (typeof output === 'string' && output) line.output = output;
    if (state === 'running' || state === 'completed' || state === 'failed') line.lifecycle = state;
    if (state === 'failed') line.isError = true;
    const diffRaw = r['diff'];
    let diff: ToolDiffFile | undefined;
    if (diffRaw && typeof diffRaw === 'object') {
      const d = diffRaw as Record<string, unknown>;
      const path = typeof d['path'] === 'string' ? d['path'] : '';
      const changeKind = d['changeKind'] === 'added' || d['changeKind'] === 'deleted' ? d['changeKind'] : 'modified';
      if (path) {
        diff = {
          path,
          changeKind,
          added: typeof d['added'] === 'number' ? d['added'] : 0,
          removed: typeof d['removed'] === 'number' ? d['removed'] : 0,
          ...(Array.isArray(d['lines']) ? { lines: d['lines'].filter((item): item is string => typeof item === 'string') } : {}),
        };
      }
    }
    return diff ? { line, diff } : { line };
  } catch {
    return null;
  }
}

// Keep the user's words as the first prompt and native thread preview. A new
// fork can have context, but a resumed thread already owns its entire history.
export function requestReply(
  workspace: Workspace,
  tabId: string,
  item: QueuedMessage,
  history: ChatMessage[],
  signal: AbortSignal,
  onText: (text: string) => void,
  onReasoning?: (reasoning: string) => void,
  onTool?: (tool: StreamedToolUpdate) => void,
  onConfigWarning?: (message: string) => void,
  resume?: CodexResume | null,
  onThread?: (thread: CodexResume) => void,
  onCommands?: (catalog: SlashCatalog) => void,
  remoteTaskId?: string,
  onApproval?: (approval: TurnApproval | null) => void,
  discussion?: OrchestrationDiscussion,
  messageId?: string,
  agentSession?: AgentSessionRef | null,
  onSession?: (ref: AgentSessionRef) => void,
  onModels?: (catalog: AgentSessionModels) => void,
) {
  const codex = item.targetAgent === 'codex';
  const skills = codex ? turnSkills(item.markdown, item.pickedSkills ?? []) : [];
  const seed = (codex && !resume) || !isRemote ? codexSeedHistory(history) : [];
  const previous = history.at(-1);
  const previousMessageId = !isRemote && previous?.role === 'assistant' && previous.id;
  let pendingApprovalId: string | undefined;
  // Stream each fragment straight into the transcript; the row's paced-text hook
  // schedules how much of it reaches the markdown tree on the display's frames.
  const output = new Channel<TurnUpdate>((update) => {
    if (update.session?.agent === item.targetAgent) onSession?.(update.session);
    if (update.models?.agent === item.targetAgent) onModels?.(update.models);
    if (update.approval) {
      pendingApprovalId = update.approval.id;
      onApproval?.(update.approval);
    }
    if (update.approvalResolved && update.approvalResolved === pendingApprovalId) {
      pendingApprovalId = undefined;
      onApproval?.(null);
    }
    if (codex && !resume && update.resume) onThread?.(update.resume);
    if (update.commands?.agent === item.targetAgent) onCommands?.(update.commands);
    const delta = update.delta;
    if (!delta) return;
    if (delta.startsWith(REASONING_PREFIX)) {
      onReasoning?.(delta.slice(REASONING_PREFIX.length));
    } else if (item.targetAgent === 'codex' && delta.startsWith(CODEX_WARNING_PREFIX)) {
      onConfigWarning?.(delta.slice(CODEX_WARNING_PREFIX.length));
    } else if (delta.startsWith(TOOL_PREFIX)) {
      const parsed = parseToolChunk(delta.slice(TOOL_PREFIX.length));
      if (parsed) onTool?.(parsed);
    } else {
      onText(delta);
    }
  });
  if (discussion) {
    return AppService.discussOrchestration.with({ signal })(discussion, output);
  }
  if (item.pluginRequest) {
    if (isRemote) throw new Error('插件任务仅限本机桌面');
    return PluginService.runTask.with({ signal })(item.pluginRequest, tabId, output);
  }
  if (remoteTaskId)
    return isRemote
      ? resumeRemoteTurn(signal, remoteTaskId, output)
      : AppService.followMobileChatTurn.with({ signal })(remoteTaskId, output);
  const request: TurnRequest = {
    ...item.settings,
    displayPrompt: item.markdown || '请分析附件',
    ...(messageId && !isRemote ? { messageId } : {}),
    ...(previousMessageId ? { previousMessageId } : {}),
    tabId,
    ...(agentSession ? { agentSession } : {}),
    ...(codex && resume ? { resume } : {}),
    ...(seed.length ? (codex && !resume ? { history: seed } : { displayHistory: seed }) : {}),
    ...(skills.length ? { skills } : {}),
    agent: item.targetAgent,
    path: workspace.path,
    branch: workspace.branch,
    ...turnContent(item, agentSession ? [] : history),
  };
  return isRemote
    ? sendRemoteTurn({ signal }, request, output, item.failure?.remoteTaskId)
    : AppService.chat.with({ signal })(request, output);
}
