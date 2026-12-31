import type { PickedSkill } from '@/chat/features/composer/lib/slash-picker';
import type { Model, TurnRejection } from '@/mygo';

export type AgentId =
  | 'claude'
  | 'codex'
  | 'pi'
  | 'antigravity'
  | 'opencode'
  | 'cursor'
  | 'dsh'
  | 'hermes'
  | 'gemini'
  | 'kimi'
  | 'copilot'
  | 'omp'
  | 'grokbuild'
  | 'codebuddy'
  | 'qoder'
  | 'qoder-cn'
  | 'mcode'
  | 'zcode'
  | 'stepcode'
  | 'openclaw';

export type PermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access';

export type SessionOptionSelectChoice = {
  value: string;
  label: string;
  shortLabel?: string;
  description?: string;
  legacy?: boolean;
};

export type SessionOptionKind =
  { type: 'select'; currentValue?: string; choices: SessionOptionSelectChoice[] } | { type: 'boolean'; currentValue: boolean };

export type SessionOptionDescriptor = {
  id: string;
  label: string;
  category: string;
  transport: 'agent-session';
  settable: boolean;
  valueSource: 'reported' | 'default' | 'dispatched' | 'unknown';
  kind: SessionOptionKind;
  disabledReason?: string;
  fallbackModel?: string;
  activeValue?: string;
};

export type EffortChoice = SessionOptionSelectChoice;

export type AgentDef = {
  id: AgentId;
  label: string;
  models: (Model & SessionOptionSelectChoice)[];
  defaultModel: string;
  efforts: EffortChoice[];
  supportsUltracode?: boolean;
  supportsFastMode?: boolean;
  speedTiers?: SessionOptionSelectChoice[];
  permissionModes: PermissionMode[];
};

export type AgentSelection = {
  model: string;
  effort?: string;
  fastMode?: boolean;
  serviceTier?: string;
};

export type Attachment = {
  id: string;
  name: string;
  dataUrl: string;
  kind: 'image' | 'file';
  text?: string;
};

export type ReplyTarget = {
  messageId: string;
  author: 'user' | 'agent';
  excerpt: string;
  agentLabel?: string;
};

export type ReplyQuote = {
  messageId?: string;
  author: 'user' | 'agent';
  label: string | null;
  excerpt: string;
};

export type ToolLine = {
  /** Provider call identity, scoped to this assistant turn. Historical rows may not have one. */
  callId?: string;
  kind: 'read' | 'edit' | 'run' | 'search';
  label: string;
  detail?: string;
  command?: string;
  output?: string;
  filePath?: string;
  isError?: boolean;
  /** Explicit live tool outcome, independent of the enclosing turn. Legacy tool lines omit it. */
  lifecycle?: 'running' | 'completed' | 'failed' | 'interrupted';
  images?: string[];
};

export type ToolDiffFile = {
  path: string;
  oldPath?: string;
  changeKind: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  lines?: string[];
};

export type ToolRun = {
  title: string;
  lines: ToolLine[];
  diffs?: ToolDiffFile[];
};

export type TranscriptBlock =
  { kind: 'reasoning'; text: string } | { kind: 'tool-run'; run: ToolRun } | { kind: 'text'; text: string };

export type HarnessSwitchInfo = {
  fromAgent: AgentId;
  fromModel?: string;
  fromModelLabel: string;
  toAgent: AgentId;
  toModel?: string;
  toModelLabel: string;
  via?: 'composer' | 'cli';
};

export type ChatAppearanceWidth = 'comfortable' | 'wide' | 'full';

export type ChatAppearanceSettings = {
  fontSize: number;
  width: ChatAppearanceWidth;
};

export type QuickCommand = {
  id: string;
  title: string;
  command: string;
  scope: 'workspace' | 'global';
  workspacePath?: string;
} & (
  | { action: 'terminal-command'; appendEnter: boolean }
  | { action: 'agent-prompt'; agent: AgentId }
  // Existing chat templates have never been executable shell commands.
  | { action: 'draft' }
);

export type ChatMessage = {
  /** Monotonic within the local conversation, even across a rewind. */
  changeTurn?: number;
  id: string;
  role: 'user' | 'assistant';
  kind?: 'message' | 'harness-switch';
  markdown: string;
  reasoning?: string;
  /** Historical relative file paths resolve against the recorded working directory, not the host tab. */
  sourceWorkspacePath?: string;
  timestamp: number;
  agent?: AgentId;
  model?: string;
  modelLabel?: string;
  harnessSwitch?: HarnessSwitchInfo;
  replyQuote?: ReplyQuote;
  images?: Attachment[];
  pickedSkills?: PickedSkill[];
  toolRun?: ToolRun;
  blocks?: TranscriptBlock[];
  streaming?: boolean;
  streamingPhase?: 'connecting' | 'thinking' | 'streaming';
  stopped?: boolean;
  failed?: boolean;
  workedSeconds?: number;
};

export type QueuedMessage = {
  pluginRequest?: string;
  pickedSkills?: PickedSkill[];
  id: string;
  /** Only an explicit retry may send a held item. */
  failure?: TurnRejection & { remoteTaskId?: string };
  markdown: string;
  images: Attachment[];
  replyQuote?: ReplyQuote;
  timestamp: number;
  /** The agent this message was addressed to when it was queued. */
  targetAgent: AgentId;
  settings: TurnSettings;
};

export type TurnSettings = {
  model: string;
  effort: string;
  fast: boolean;
  permissionMode?: PermissionMode;
  plan: boolean;
};

export type ComposerNotice = {
  id: string;
  kind: 'error' | 'info';
  text: string;
};
