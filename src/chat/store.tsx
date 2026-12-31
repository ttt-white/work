import type { WorkWorkspaceChatInput, WorkWorkspaceChatTarget } from '../../packages/plugin-sdk/src/sdk';
import { agentSpec, sessionModels } from './agent-registry';
import { refreshRuntimeModels, sessionModelSelection } from './features/agents/lib/model-refresh';
import type { AgentSessionRef, AgentAvailability } from '@/mygo';
import { actionPopoverAnchor, type ActionPopoverAnchor } from './shared/lib/action-popover';
import { allocatePluginPane, pluginPaneId, canReusePluginPane, type PluginPane } from './plugins/workspace/plugin-panes';
import type { PluginTaskBinding } from './plugins/workspace/plugin-panes';
import { initialWorkspace as readInitialWorkspace } from './app/initial-workspace';
import { isThemeStyle, type ThemeStyle } from './features/settings/lib/theme-styles';
import { requestNativeChatMessageReveal } from './features/chat/lib/message-reveal';
import {
  clearPluginTheme,
  ensureWorkerStarted,
  getPlugins,
  hasSelectedPanel,
  localPlugins,
  refreshPlugins,
  runPluginSlash,
  selectPanel,
  subscribePlugins,
} from './plugins/client';
import { resolvePluginPage, type PluginPageTarget } from './plugins/model';
import { panelTaskManifest } from './plugins/panels/panel-task';
import {
  agentCommandPreview,
  agentPermission,
  agentSurface,
  launchAgents,
  newAgentSelection,
  readAgentPreferences,
  terminalAgentArgs,
  type AgentPreferences,
} from './features/agents/lib/agent-preferences';
import { readDocument } from './features/editor/lib/preview-bytes';
import { hostStorageKey, isRemote, windowsHost, remoteID, remoteOffline } from './shared/lib/remote-window';
import { RemoteService, UnconfirmedRemoteTurn, needsSubscription, stopRemoteTurn, type RemoteTask } from './service';
import type { SessionIdentity, SessionIdentities } from './features/chat/lib/session-archive';
import type { SidebarBody } from './features/sidebar/lib/rail-layout';
import {
  automationLocation,
  sameAutomationPage,
  type AutomationLocation,
} from './features/automations/lib/automation-navigation';
import {
  closeNotebook,
  notebookBusy,
  notebookOpen,
  notebookRun,
  releaseClosedNotebooks,
  useRunningNotebooks,
} from '@/chat/features/editor/lib/notebook-sessions';
import { useEditorClose } from './app/editor-close';
import {
  movePane,
  resizeGrid,
  retainPanes,
  showPane,
  splitOptions,
  splitPane,
  swapPanes,
  visiblePanes,
  type PaneGrid,
  type SplitDirection,
  type SplitSide,
} from './shared/lib/pane-grid';
import { readQuickCommands, quickCommandMatches, terminalCommandLine } from '@/chat/features/composer/lib/quick-commands';
import { antigravityContext, queueBatchBlock } from '@/chat/features/chat/lib/turn-content';
import {
  newOrchestration,
  orchestrationMessages,
  planIssue,
  planTasks,
  safeWorkerOptions,
  workerAgents,
  workerContext,
  type WorkerPlanning,
  type WorkerSeed,
} from '@/chat/features/orchestration/lib/orchestration';
import {
  draftSlashCommand,
  orchestrationInvocation,
  retainedPicks,
  sessionCommands,
  turnSkills,
  type PickedSkill,
} from '@/chat/features/composer/lib/slash-picker';
import { readSidebarPreference, useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { useRailPreferences } from './features/sidebar/lib/use-rail-preferences';
import { activityPreferences } from './features/sidebar/lib/activity-bar';
import { readBranchSettings, branchSettingsKey } from '@/chat/features/workspace/lib/worktree-naming';
import { diskText, withFinalNewline } from '@/chat/features/editor/lib/editor-text';
import { editorPreferences, useEditorPreferences } from '@/chat/features/editor/lib/editor-preferences';
import type { CommitFailure } from '@/chat/features/source-control/lib/git-recovery';
import { cleanDiagnostic, currentRecovery, type RecoveryContext } from '@/chat/features/source-control/lib/git-recovery-context';
import type { ResourceBinding } from '@/chat/features/resources/lib/resource-manager';
import type { TerminalHandoff } from '@/chat/features/terminal/lib/terminal-handoff';
import type { ExplorerRoute, ConversationPreview, FileLinkRequest } from './features/files/lib/conversation-files';
import { shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { listenForWorkbenchKeys, shortcutCovered, terminalOwnsShortcut } from '@/chat/shared/lib/workbench-shortcuts';
import {
  fitSidebars,
  LEFT_MAX,
  LEFT_MIN,
  RIGHT_MAX,
  RIGHT_MIN,
  readSidebarLayout,
  type LeftSidebarView,
  type RightSidebarTab,
  type SidebarLayout,
  type SidebarViewport,
} from './features/sidebar/lib/sidebar-layout';
import { requestExplorerFind } from '@/chat/features/files/lib/explorer-find';
import {
  fileName,
  fileParent,
  fileScopeOf,
  inFolder,
  isMarkdown,
  renamePath,
  structuredView,
} from '@/chat/features/files/lib/workspace-files';
import type {
  AgentCLI,
  ChatRewindPreview,
  WorkspaceDocument,
  WorkspaceFileAction,
  WorkspaceFileResult,
  WorkspaceFileScope,
  WorkspaceFolderReview,
} from '@/mygo';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Channel, isMyGo } from 'mygo-runtime';
import {
  AGENT_NAMES,
  AGENT_ORDER,
  AGENT_PERMISSION_MODES,
  agentDefinition,
  chatPermissionMode,
  perAgent,
  selectModel,
} from '@/chat/data';
import { chatSummary, updateStreamSummary, sameFields, sameItems, reuseMap } from './features/chat/lib/chat-summary';
import {
  createEditorSnapshots,
  recovery,
  recoveryError,
  recoveryScope,
  type RecoveryRow,
} from './features/chat/lib/recovery-drafts';
import { createChatDrafts, type DraftTarget } from './features/chat/lib/chat-drafts';
import { createDraftBuffer } from './features/chat/lib/draft-buffer';
import { applyStreamPatch, createStreamBuffer } from './features/chat/lib/stream-buffer';
import { applyImageEdit, type ImageEdit } from './features/composer/lib/image-draft';
import { readAttachments, readDroppedImages, requestReply } from '@/chat/reply';
import { storedCodexResume } from '@/chat/features/chat/lib/codex-conversation';
import { readStoredHistory, readStoredSelections } from './features/chat/lib/stored-history';
import { appendNativeChatQuote } from '@/chat/features/composer/lib/quote';
import { interruptRunningTools } from '@/chat/features/transcript/lib/tool-run-lifecycle';
import { voicePreferences, type VoicePreferences } from '@/chat/features/composer/lib/dictation';
import type { FileLocation } from '@/chat/features/markdown/lib/markdown-file-target';
import { rememberEmpty, rootState, wasEmptied, type RootState } from '@/chat/features/workspace/lib/workspace-root';
import { tabCloseBlock, bulkCloseDecision } from '@/chat/features/workspace/lib/tab-close-policy';
import type {
  AgentDef,
  AgentId,
  AgentSelection,
  Attachment,
  ChatAppearanceSettings,
  ChatAppearanceWidth,
  ChatMessage,
  ComposerNotice,
  HarnessSwitchInfo,
  PermissionMode,
  QueuedMessage,
  QuickCommand,
  ReplyTarget,
} from '@/chat/types';
import {
  normalizeVaultView,
  VAULT_VIEW_KEY,
  vaultCodexResume,
  vaultMessages,
  vaultTabTitle,
  type VaultDepth,
} from '@/chat/features/sidebar/lib/vault-view';
import type { TabOrder } from '@/chat/features/workspace/lib/tab-navigation';
import { checkedCommitVersion, stageEntries } from '@/chat/features/source-control/lib/git-stage';
import type { GitView } from '@/chat/features/source-control/lib/git-review';
import { gitViewKey, gitViewTitle } from '@/chat/features/source-control/lib/git-view';
import {
  AppService,
  events,
  type PluginRef,
  type PluginRequest,
  type ProjectAdmission,
  type ProjectAdmissionResult,
  type ProjectCloneProgress,
  type AutomationRunDetail,
  type OrchestrationDiscussion,
  type OrchestrationRun,
  type ResourceTarget,
  type TerminalStartResult,
  type GitChangeAction,
  type GitCommitAction,
  type GitRemoteRequest,
  type GitRemoteResult,
  type GitOperation,
  type GitActionResult,
  type CodexResume,
  type Model,
  type SessionRecord,
  type SlashCatalog,
  type TurnApproval,
  type TurnUsage,
  type Workspace,
} from '@/mygo';

export type Theme = 'light' | 'dark';
export type ThemeMode = Theme | 'system';
export type { RightSidebarTab } from './features/sidebar/lib/sidebar-layout';
export type SettingsSectionId =
  | 'general'
  | 'remote'
  | 'agents'
  | 'orchestration'
  | 'automations'
  | 'chat-voice'
  | 'skills-mcp'
  | 'plugins'
  | 'workspace'
  | 'links'
  | 'git'
  | 'appearance'
  | 'shortcuts'
  | 'project';
export type { SplitDirection, SplitSide } from './shared/lib/pane-grid';

type Conversation = {
  changeId: string;
  changeTurn: number;
  hasChangeHistory: boolean;
  agentSessions: Partial<Record<AgentId, AgentSessionRef>>;
  runtimeModels: Partial<Record<AgentId, Model[]>>;
  startedAt: number;
  planning: WorkerPlanning | undefined;
  coordinatorTarget: { id: string; continueCompleted: boolean } | undefined;
  approval: (TurnApproval & { agent: AgentId; mobileTaskId?: string }) | null;
  runningPermission: PermissionMode | 'plan' | null;
  runtimeCommands: SlashCatalog | null;
  pickedSkills: PickedSkill[];
  resumeQuery: string | null;
  messages: ChatMessage[];
  codexResume: CodexResume | null;
  configWarnings: string[];
  loadingHistory: boolean;
  draft: string;
  attachments: Attachment[];
  replyTarget: ReplyTarget | null;
  interactionMode: 'default' | 'plan';
  usage: TurnUsage | null;
  historyStart: number;
};

type SessionState = Conversation & {
  hasUnreadReply?: boolean;
  remoteTaskId?: string;
  mobileTaskId?: string;
  activeAgent: AgentId;
  selections: Record<AgentId, AgentSelection>;
  permissions: Record<AgentId, PermissionMode>;
  pendingSwitch: AgentId | null;
  switching: boolean;
  isWorking: boolean;
  isStopping: boolean;
  queue: QueuedMessage[];
  editingQueueId: string | null;
  pendingOptionIds: string[];
  pickerRequest: { id: string; nonce: number } | null;
  notices: ComposerNotice[];
  suggestionIndex: number;
  draftVersion: number;
  findOpen: boolean;
  findQuery: string;
  revealLatestVersion: number;
  mcpTrayOpen: boolean;
  mcpTrayOpens: number;
  sourceSessionId: string | null;
};

export type ChatTabState = {
  pluginChat?: { key: string; id: string };
  id: string;
  kind: 'chat';
  title?: string;
  color?: string | null;
  pinned?: boolean;
  session: SessionState;
};
export type FileTabState = {
  id: string;
  kind: 'file';
  title: string;
  color?: string | null;
  pinned?: boolean;
  path: string;
  projectPath: string;
  readOnly?: boolean;
  linked?: boolean;
  documentPreview?: WorkspaceDocument;
  /** A user opened this workspace file as an independent, read-only viewer. */
  previewOnly?: boolean;
  gitView?: GitView;
  preview?: boolean;
  markdownMode?: 'source' | 'rich' | 'preview';
  structuredMode?: 'source' | 'rich';
  editingChanges?: boolean;
  markdownSource?: string;
  hideFrontMatter?: boolean;
  showOutline?: boolean;
  blankReceipt?: string;
  savedVersion?: string;
  editorScope?: import('../mygo').EditorScope;
  diskVersion?: string;
  moving?: boolean;
  sessionLog?: { agent: string; id: string; filePath: string; updatedAt: number };
  sessionLogTruncated?: boolean;
  sessionLogError?: string;
  content: string;
  draft?: string;
  revealLocation?: FileLocation & { noteId?: string };
  saving?: boolean;
  reloading?: 'reload' | 'keep';
  saveError?: string;
  diskChange?: { kind: 'changed'; content: string } | { kind: 'unavailable'; message: string };
  status: 'loading' | 'ready' | 'error';
  error: string;
};

export function isDirtyFileTab(tab: WorkbenchTab): tab is FileTabState & { draft: string } {
  return tab.kind === 'file' && tab.draft !== undefined && tab.draft !== tab.content;
}

// A chat can switch providers. Never reinterpret the previous provider's
// history ID as the live session of the newly selected CLI.
export function terminalResumeSource(session: Pick<ChatState, 'sourceSessionId' | 'agentSessions'>, agent: AgentId) {
  const ref = session.agentSessions[agent];
  if (ref && agentSpec(agent)?.resumeFlag) return { agentSession: ref };
  return { sessionId: session.sourceSessionId?.startsWith(agent + ':') ? session.sourceSessionId : '' };
}

export type TerminalPaneState = {
  id: string;
  title: string;
  agent?: AgentId | null;
  sessionId?: string | null;
  agentSession?: AgentSessionRef;
  model?: string | null;
  workspacePath: string;
  initialDirectory?: string;
  command: string;
  launchCommand?: string;
  agentArgs?: string;
  startupCommand?: string | null;
  launchOptions?: { effort: string; fast: boolean };
  pluginRequest?: string | null;
  handoff?: TerminalHandoff | null;
  ptyId: string | null;
  status: 'starting' | 'running' | 'exited' | 'error';
  error: string;
  inheritCwdFrom?: string;
  restartVersion?: number;
};
export type TerminalTabState = {
  id: string;
  kind: 'terminal';
  color?: string | null;
  pinned?: boolean;
  title: string;
  agent?: AgentId | null;
  command: string;
  pane: TerminalPaneState;
};
export type WorkbenchTab = ChatTabState | FileTabState | TerminalTabState;
export type WorkbenchGroup = {
  pluginTask?: PluginPane;
  id: string;
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  recentTabIds: string[];
  recentQuickCommandId?: string;
  launcher?: boolean;
};

export function groupWindowMoveBlockReason(group: WorkbenchGroup): string | undefined {
  if (group.tabs.some((tab) => tab.kind === 'terminal')) return '暂不支持跨窗口移动终端，请先关闭终端标签页';
  if (group.tabs.some((tab) => tab.kind === 'file')) return '暂不支持跨窗口移动文件标签页，请先保存并关闭它们';
  if (
    group.tabs.some(
      (tab) =>
        tab.kind === 'chat' &&
        (tab.session.isWorking ||
          tab.session.isStopping ||
          tab.session.queue.length > 0 ||
          tab.session.messages.some((message) => message.streaming)),
    )
  ) {
    return '请等所有对话和排队消息完成后再移动分组';
  }
  if (group.tabs.length === 0) return '没有可移动的标签页';
  if (
    group.tabs.some(
      (tab) => tab.kind === 'chat' && (tab.session.draft || tab.session.attachments.length || tab.session.replyTarget),
    )
  ) {
    return '请先处理草稿、附件和引用，再移动分组';
  }
  if (group.tabs.some((tab) => tab.kind === 'chat' && tab.session.messages.length > 80)) {
    return '超过 80 条消息的标签页暂不能安全移动';
  }
  return undefined;
}
export type WorkbenchNode =
  | { kind: 'group'; group: WorkbenchGroup }
  | { kind: 'split'; id: string; direction: SplitDirection; ratio: number; first: WorkbenchNode; second: WorkbenchNode };
type Workbench = {
  root: WorkbenchNode;
  activeGroupId: string;
  commitDraft?: string;
  commitFailure?: CommitFailure;
  remoteFailure?: string;
  lastClosed?: ChatTabState | { kind: 'file'; path: string; gitView?: GitView };
  sleeping?: boolean;
  rememberedEmpty?: boolean;
  restoredPanes?: string[];
  visited?: number;
};
export type WorkspaceTabSummary = {
  groupId: string;
  tabId: string;
  title: string;
  kind: WorkbenchTab['kind'];
  agent?: AgentId;
  file?: string;
  conflict?: string;
  current: boolean;
  recency: number;
};
export type WorkspaceActivity = {
  tabs: WorkspaceTabSummary[];
  sleeping: boolean;
  visited: number;
  terminalCount: number;
  ptyIds: string[];
  agents: {
    groupId: string;
    tabId: string;
    agent: AgentId;
    title: string;
    working: boolean;
    waiting?: boolean;
    untouchedStarter?: boolean;
    failed?: boolean;
    sourceId?: string | null;
    model?: string;
    unread?: boolean;
    hasTurn?: boolean;
    latest?: number;
    preview?: string;
  }[];
};
type WorkspaceEntry = { workspace: Workspace; workbench: Workbench };
type ModelCatalog = Record<AgentId, Model[]>;
const FILE_RELOAD_UNDO_MS = 8000;
type ToastState = { id: string; text: string; canUndo?: boolean };
type RunningTabClose = { title: string; kind: 'chat' | 'terminal' | 'notebook'; confirm: () => void };
type BulkTabClose = { groupId: string; kind: 'others' | 'editors'; keepTabId: string | null; tabIds: string[] };
type DirtyFileClose = { groupId: string; tabId: string; title: string; remaining: readonly string[] };

type SidebarSize = { width: number; maxWidth: number };
type FittedSidebars = ReturnType<typeof fitSidebars>;

export type ShellState = SidebarLayout &
  Pick<FittedSidebars, 'sidebarOpen' | 'rightSidebarOpen'> & {
    workspaceView: RootState | 'starting';
    workspaceActivity: ReadonlyMap<string, WorkspaceActivity>;
    sessionIdentities: SessionIdentities;
    resourceBindings: ReadonlyMap<string, ResourceBinding>;
    voice: VoicePreferences;
    theme: Theme;
    themeMode: ThemeMode;
    themeStyle: ThemeStyle;
    transparencyEffects: boolean;
    workspace: Workspace;
    workspaceBusy: boolean;
    workspaceDetailsBusy: boolean;
    gitBusy: boolean;
    commitDraft: string;
    commitFailure: CommitFailure | null;
    remoteFailure: string;
    catalogBusy: boolean;
    catalogWarning: string;
    available: AgentId[];
    catalog: ModelCatalog;
    agentAvailability: AgentAvailability[];
    launchAgents: AgentId[];
    cliRows: AgentCLI[];
    cliChecking: boolean;
    cliUpdating: AgentId | null;
    cliError: string;
    workspaceLocked: boolean;
    anyChatActive: boolean;
    explorerRoute: ExplorerRoute | null;
    conversationPreview: ConversationPreview | null;
    sidebarReveal: number;
    canGoBack: boolean;
    canGoForward: boolean;
    sessionHistory: SessionRecord[];
    sessionHistoryDepth: VaultDepth | null;
    sessionHistoryBusy: boolean;
    sessionHistoryError: boolean;
    sessionHistoryUpdatedAt: number | null;
    root: WorkbenchNode;
    activeGroupId: string;
    expandedGroupId: string | null;
    grid: PaneGrid;
    paneGroups: ReadonlyMap<string, { group: WorkbenchGroup; workspace: Workspace; root: WorkbenchNode }>;
    paneCount: number;
    pinnedTabClose: { groupId: string; tabId: string; title: string } | null;
    dirtyFileClose: { tabId: string; title: string; saving: boolean; error: string; hasNext: boolean } | null;
    runningTabClose: RunningTabClose | null;
    bulkTabClose: BulkTabClose | null;
    toast: ToastState | null;
    chatAppearance: ChatAppearanceSettings;
    quickCommands: QuickCommand[];
    orchestration: WorkerSeed | null;
    sidebarBody: SidebarBody;
    pluginTaskClose: PluginTaskBinding | null;
    automationPage: AutomationLocation | null;
    pluginPage: PluginPageTarget | null;
    settingsOpen: boolean;
    settingsSection: SettingsSectionId;
    settingsProjectPath: string | null;
    settingsTarget: string | null;
    tabOrder: TabOrder;
    previewTabs: boolean;
    confirmPinnedTabClose: boolean;
    confirmRunningClose: boolean;
    showContinueInTerminalButton: boolean;
    defaultAgent: AgentId;
    agentPrefs: AgentPreferences;
    handoffRequest: {
      nonce: number;
      record: SessionRecord;
      groupId: string;
      trigger: HTMLElement | null;
      anchor: ActionPopoverAnchor;
    } | null;
    revision: number;
  };

export type ChatState = Conversation & {
  externalSendBlock?: string | null;
  draftVersion: number;
  theme: Theme;
  workspace: Workspace;
  workspaceBusy: boolean;
  catalogBusy: boolean;
  catalogWarning: string;
  agents: Record<AgentId, AgentDef>;
  available: AgentId[];
  activeAgent: AgentId;
  selections: Record<AgentId, AgentSelection>;
  permissions: Record<AgentId, PermissionMode>;
  pendingSwitch: AgentId | null;
  switching: boolean;
  isWorking: boolean;
  isStopping: boolean;
  queue: QueuedMessage[];
  editingQueueId: string | null;
  pendingOptionIds: string[];
  pickerRequest: { id: string; nonce: number } | null;
  notices: ComposerNotice[];
  suggestionIndex: number;
  workspaceLocked: boolean;
  anyChatActive: boolean;
  groupId: string;
  tabId: string;
  isActiveGroup: boolean;
  paneCount: number;
  groupTabCount: number;
  canSplit: ReturnType<typeof splitOptions>;
  tabPinned: boolean;
  isExpanded: boolean;
  findOpen: boolean;
  findQuery: string;
  revealLatestVersion: number;
  mcpTrayOpen: boolean;
  mcpTrayOpens: number;
  sourceSessionId: string | null;
};

export type ChatActions = {
  decidePlan: (id: string, action: 'edit' | 'cancel' | 'start') => void;
  refreshModels: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  chooseProject: (selected?: (path: string) => void) => Promise<void>;
  openProject: (path: string) => Promise<void>;
  switchBranch: (name: string, kind: 'local' | 'remote' | 'create') => Promise<void>;
  toggleTheme: () => void;
  setDraft: (draft: string, skills?: PickedSkill[]) => void;
  captureDictationTarget: (tabId: string) => ((editorText: string) => boolean) | null;
  appendQuote: (quote: string) => void;
  setReplyTarget: (replyTarget: ReplyTarget | null) => void;
  setFindOpen: (open: boolean) => void;
  setFindQuery: (query: string) => void;
  previewRewind?: (messageId: string) => Promise<ChatRewindPreview>;
  rewindTo: (messageId: string, files?: ChatRewindPreview) => Promise<void>;
  addFiles: (files: File[] | { images: { path: string; version: string }[]; scope: WorkspaceFileScope }) => Promise<void>;
  applyImageEdit?: (tabId: string, draftVersion: number, edit: ImageEdit, send: boolean) => void;
  removeAttachment: (id: string) => void;
  setOption: (id: string, value: string | boolean, agent?: AgentId) => void;
  switchTo: (agent: AgentId) => void;
  send: () => void;
  submitPrompt: (markdown: string) => void;
  steer: () => void;
  stop: () => void;
  sendQueuedNow: (id: string, retry?: boolean) => void;
  sendAllQueued: () => void;
  reorderQueued: (id: string, targetId: string, position: 'before' | 'after') => void;
  removeQueued: (id: string) => void;
  moveQueued: (id: string, direction: 'up' | 'down') => void;
  clearQueue: () => void;
  resumeQueue: () => void;
  beginEditQueued: (id: string) => void;
  saveQueuedEdit: (id: string, markdown: string, images: Attachment[], skills: PickedSkill[]) => void;
  cancelEditQueued: () => void;
  dismissNotice: (id: string) => void;
  pushNotice: (notice: Omit<ComposerNotice, 'id'>) => void;
  requestPicker: (id: string) => void;
  consumePickerRequest: () => void;
  runSlashCommand: (name: string, argument?: string) => boolean;
  closeResume: () => void;
  resumeHere: (record: SessionRecord, confirmed?: boolean) => Promise<void>;
  openMcpTray: () => void;
  closeMcpTray: () => void;
  clearConversation: () => void;
  compactConversation: () => void;
  rotateSuggestion: () => void;
  forkFromMessage: (messageId: string) => void;
  requestHandoff: (trigger?: HTMLElement) => void;
};

type ReplayLoad = 'ready' | 'changed' | 'failed';
type ReplayMode = 'preview' | 'resume' | 'new' | 'search';
type ReplayTarget = { groupId: string; tabId: string; ready: Promise<ReplayLoad> };

export type ReviewTarget = { groupId: string; agent: AgentId; tabId?: string };
export type ShellActions = {
  sendReviewNotes: (path: string, target: ReviewTarget, prompt: string) => Promise<boolean>;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleRightSidebar: () => void;
  setRightSidebarOpen: (open: boolean) => void;
  setLeftSidebarView: (view: LeftSidebarView) => void;
  showExplorer: () => void;
  toggleExplorer: () => void;
  setRightSidebarTab: (tab: RightSidebarTab) => void;
  openFileLink: (request: FileLinkRequest) => Promise<void>;
  revealInExplorer: (path: string, directory?: boolean) => void;
  closeConversationPreview: () => void;
  toggleRightSidebarTab: (tab: RightSidebarTab) => void;
  setSidebarWidth: (width: number) => void;
  setRightSidebarWidth: (width: number) => void;
  revealActiveWorkspace: () => void;
  admitProjects: (
    request: ProjectAdmission,
    signal: AbortSignal,
    progress: (value: ProjectCloneProgress) => void,
  ) => Promise<ProjectAdmissionResult>;
  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
  setThemeStyle: (style: ThemeStyle) => void;
  setTransparencyEffects: (enabled: boolean) => void;
  setPluginTheme: (theme: Theme | null) => void;
  refreshModels: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  chooseProject: (selected?: (path: string) => void) => Promise<void>;
  openProject: (path: string, onSelected?: () => void) => Promise<boolean>;
  openWorktree: (repositoryPath: string, id: string, branch?: string, onSelected?: () => void) => Promise<boolean>;
  isResourceBound: (id: string) => boolean;
  focusResource: (id: string) => Promise<boolean>;
  endResourceSessions: (targets: ResourceTarget[], restart: boolean) => Promise<void>;
  worktreeRemovalBlock: (path: string) => string | undefined;
  switchBranch: (name: string, kind: 'local' | 'remote' | 'create') => Promise<void>;
  stageChange: (relativePath: string, stage: boolean, reviewVersion: string) => Promise<void>;
  stageAllChanges: (stage: boolean, changes: Workspace['changes']) => Promise<void>;
  setCommitDraft: (value: string) => void;
  applyGitChanges: (action: GitChangeAction, version: string) => Promise<boolean>;
  applyCommitAction: (request: GitCommitAction) => Promise<boolean>;
  applyGitGraphAction: (path: string, token: string) => Promise<boolean>;
  recoverGitOperation: (operation: GitOperation, action: 'continue' | 'abort') => Promise<boolean>;
  startGitRecovery: (
    context: RecoveryContext,
    groupId: string,
    agent: AgentId,
    selection: AgentSelection,
    prompt: string,
  ) => boolean;
  runGraphAnalysis: (path: string, groupId: string, prompt: string) => void;
  stageSelectedChanges: (changes: Workspace['changes'], stage: boolean) => Promise<boolean>;
  openGitView: (
    view: GitView,
    mode?: 'preview' | 'permanent' | 'split',
    groupId?: string,
    location?: FileTabState['revealLocation'],
  ) => void;
  keepPreview: (id: string) => void;
  fetchGitRefs: () => Promise<boolean>;
  runGitRemote: (request: GitRemoteRequest) => Promise<boolean>;
  commitChanges: (message: string, reviewed: Workspace) => Promise<boolean>;
  refreshSessionHistory: (depth?: VaultDepth) => Promise<void>;
  openSessionRecord: (record: SessionRecord, groupId?: string, mode?: ReplayMode) => Promise<ReplayTarget | undefined>;
  handOffSessionRecord: (
    record: SessionRecord,
    groupId: string,
    agent: AgentId,
    prompt: string,
    selection: AgentSelection,
    surface: 'chat' | 'terminal',
  ) => void;
  trashSessionRecord: (record: SessionRecord) => Promise<void>;
  goBack: () => void;
  goForward: () => void;
  createTab: (groupId?: string, agent?: AgentId) => void;
  enterWorkspace: () => void;
  startWorkspaceChat: () => void;
  reopenClosedTab: () => void;
  closeTab: (groupId: string, tabId: string) => void;
  closeSessionTabs: (key: string, onClosed: (key: string) => void) => void;
  closeOtherTabs: (groupId: string, keepTabId: string) => void;
  closeEditorTabs: (groupId: string) => void;
  resolveRunningTabClose: (request: RunningTabClose, confirm: boolean, skip: boolean) => void;
  resolveBulkTabClose: (confirm: boolean) => void;
  setTabTitle: (groupId: string, tabId: string, title: string) => void;
  setTabColor: (groupId: string, tabId: string, color: string | null) => void;
  togglePin: (groupId: string, tabId: string) => void;
  confirmClosePinnedTab: (dontAskAgain: boolean) => void;
  cancelClosePinnedTab: () => void;
  activateTab: (groupId: string, tabId: string) => void;
  setActiveGroup: (groupId: string) => void;
  moveTab: (sourceGroupId: string, tabId: string, targetGroupId: string, anchorTabId: string | null, side?: SplitSide) => void;
  splitGroup: (groupId: string, direction: SplitDirection) => void;
  splitTerminalPane: (groupId: string, tabId: string, direction: SplitDirection) => void;
  splitGroupWithTab: (
    sourceGroupId: string,
    tabId: string,
    targetGroupId: string,
    direction: SplitDirection,
    side: SplitSide,
  ) => void;
  closePane: (groupId: string) => void;
  setSplitRatio: (splitId: string, ratio: number) => void;
  toggleExpandGroup: (groupId: string) => void;
  addWorkspaceFolder: (review: WorkspaceFolderReview) => Promise<boolean>;
  followFileRename: (root: string, from: string, to: string) => void;
  editWorkspaceItem: (scope: WorkspaceFileScope, action: WorkspaceFileAction) => Promise<WorkspaceFileResult>;
  createMarkdown: (scope: WorkspaceFileScope, template: string, groupId: string) => Promise<void>;
  openMarkdownPreview: (path: string, groupId?: string, sourceId?: string, split?: boolean) => void;
  setEditorPanel: (tabId: string, key: 'hideFrontMatter' | 'showOutline', visible: boolean) => void;
  setEditorMode: (tabId: string, mode: 'source' | 'rich' | 'edit' | 'changes') => void;
  openFile: (relativePath: string, groupId?: string, location?: FileLocation, mode?: 'preview' | 'permanent' | 'split') => void;
  openPreviewTab: (project: string, path: string) => () => void;
  openSessionLog: (record: SessionRecord, groupId?: string) => Promise<void>;
  refreshSessionLog: (tabId: string) => Promise<void>;
  requestSessionHandoff: (record: SessionRecord, groupId: string, trigger?: HTMLElement) => void;
  consumeSessionHandoff: (nonce: number) => void;
  finishFileReveal: (tabId: string, location: FileLocation) => void;
  retryOpenFile: (tabId: string) => void;
  checkFileOnDisk: (tabId: string, signal: AbortSignal) => Promise<void>;
  reloadFileFromDisk: (tabId: string) => Promise<boolean>;
  keepFileEdits: (tabId: string, reviewedDisk: string) => Promise<boolean>;
  overwriteFileFromDraft: (tabId: string, resolution: { disk: string; draft: string }) => Promise<boolean>;
  editFile: (tabId: string, text: string) => void;
  editDocument: (tabId: string, expected: string, text: string, output?: boolean) => boolean;
  restoreSnapshot: (revision: string) => Promise<void>;
  flushSnapshots: () => void;
  saveFile: (tabId: string) => Promise<boolean>;
  resolveDirtyFileClose: (choice: 'save' | 'discard' | 'cancel') => void;
  setChatFontSize: (action: 'increase' | 'decrease' | 'reset') => void;
  setChatWidth: (width: ChatAppearanceWidth) => void;
  saveQuickCommand: (input: QuickCommand) => boolean;
  deleteQuickCommand: (id: string) => void;
  runQuickCommand: (id: string, groupId: string, workspace: string, project: string) => void;
  moveGroupToNewWindow: (groupId: string) => Promise<void>;
  openOrchestration: (runId?: string, taskId?: string, acceptance?: boolean) => void;
  workerReportNeeded: (tabId: string, runId: string, completedAt: number) => boolean;
  addressCoordinator: (tabId: string, runId?: string, continueCompleted?: boolean) => void;
  publishWorkerReport: (run: OrchestrationRun) => void;
  adoptWorkerTerminal: (run: OrchestrationRun, index: number) => Promise<void>;
  closeOrchestration: (started?: boolean) => void;
  openWorkerChat: (run: OrchestrationRun, index: number) => Promise<void>;
  insertWorkerReport: (markdown: string) => void;
  launchPluginTask: (request: PluginRequest, groupId: string, path: string) => string;
  openPluginDraft: (
    scope: PluginRef,
    destination: 'workbench' | 'orchestration',
    prompt: string,
    agent?: AgentId,
    selection?: AgentSelection | null,
  ) => void;
  openRemoteTask: (id: string, path: string) => Promise<boolean>;
  openPluginTask: (task: PluginTaskBinding) => void;
  openPluginChat: (scope: PluginRef, input: WorkWorkspaceChatInput) => Promise<WorkWorkspaceChatTarget>;
  syncPluginPanes: (tasks: PluginTaskBinding[], allocate: boolean) => void;
  updatePluginPane: (id: string, changes: Partial<Pick<PluginPane, 'pinned' | 'draft' | 'deliveryOpen'>>, owner?: string) => void;
  resolvePluginClose: (task: PluginTaskBinding, hide: boolean) => void;
  openAutomations: (taskId?: string, runId?: string) => void;
  navigateAutomation: (from: AutomationLocation, to: AutomationLocation, returning?: boolean) => void;
  closeAutomations: () => void;
  openAutomationResult: (detail: AutomationRunDetail) => Promise<void>;
  openSettings: (section?: SettingsSectionId, projectPath?: string | null, target?: string) => void;
  closeSettings: () => void;
  openPluginPage: (target: PluginPageTarget) => void;
  switchPluginProject: (from: PluginPageTarget, path: string) => Promise<boolean>;
  enablePluginProjectUpdates: (target: PluginPageTarget) => void;
  openWorklogSource: (route: {
    kind: string;
    path?: string;
    tab?: string;
    message?: string;
    session?: string;
    task?: string;
    run?: string;
  }) => Promise<void>;
  closePluginPage: (onClosed?: () => void) => void;
  guardPluginPageClose: (guard: () => Promise<boolean>) => () => void;
  returnToWorkspaces: (body?: SidebarBody) => void;
  guardSettingsLeave: (guard: () => Promise<boolean>) => () => void;
  setSettingsSection: (section: SettingsSectionId, projectPath?: string | null) => void;
  setConfirmPinnedTabClose: (enabled: boolean) => void;
  setTabOrder: (order: TabOrder) => void;
  setPreviewTabs: (enabled: boolean) => void;
  setConfirmRunningClose: (enabled: boolean) => void;
  setVoice: (patch: Partial<VoicePreferences>) => void;
  setShowContinueInTerminalButton: (enabled: boolean) => void;
  setDefaultAgent: (agent: AgentId) => void;
  setAgentPreferences: (prefs: AgentPreferences) => void;
  refreshAgents: () => void;
  updateCLI: (agent: AgentId) => Promise<void>;
  openTerminalTab: (options?: {
    groupId?: string;
    agentArgs?: string;
    initialDirectory?: string;
    workspacePath?: string;
    agent?: AgentId | null;
    sessionId?: string;
    agentSession?: AgentSessionRef;
    model?: string;
    command?: string;
    title?: string;
    startupCommand?: string;
    attachedPty?: string;
    pluginRequest?: string;
    handoff?: { prompt: string; effort: string; fast: boolean };
  }) => void;
  updateTerminalPane: (
    paneId: string,
    patch: Partial<
      Pick<TerminalPaneState, 'ptyId' | 'command' | 'title' | 'status' | 'error' | 'handoff' | 'startupCommand' | 'pluginRequest'>
    >,
  ) => void;
  continueInTerminal: (options: {
    workspacePath?: string;
    agent: AgentId;
    sessionId?: string;
    agentSession?: AgentSessionRef;
    model?: string;
  }) => Promise<void>;
  dismissToast: () => void;
  undoToast: (id: string) => void;
  notifyToast: (text: string, undo?: () => void) => void;
  removeProject: (path: string, confirmed: string[]) => Promise<void>;
  sleepWorkspace: (path: string) => number;
  markAgentRead: (tabId: string, read: boolean) => void;
};

type SessionContext = { groupId: string; tabId: string; session: SessionState };
type SavedPreferences = SidebarLayout & {
  voice: VoicePreferences;
  theme: Theme;
  themeMode: ThemeMode;
  themeStyle: ThemeStyle;
  transparencyEffects: boolean;
  sidebarWidth: number;
  rightSidebarWidth: number;
  tabOrder: TabOrder;
  previewTabs: boolean;
  confirmPinnedTabClose: boolean;
  confirmRunningClose: boolean;
  showContinueInTerminalButton: boolean;
  defaultAgent: AgentId;
  agentPrefs: AgentPreferences;
  chatFontSize: number;
  chatWidth: ChatAppearanceWidth;
  quickCommands: QuickCommand[];
};

export const MIN_CHAT_FONT_SIZE = 12;
export const MAX_CHAT_FONT_SIZE = 28;
export const DEFAULT_CHAT_FONT_SIZE = 13;

const SHELL_STORAGE_KEY = hostStorageKey('work-shell-preferences');
const DRAFTS_STORAGE_KEY = hostStorageKey('work-workspace-drafts-v1');
const CONVERSATIONS_STORAGE_KEY = hostStorageKey('work:conversations:v1');
const TRANSFER_STORAGE_PREFIX = hostStorageKey('work:window-transfer:');

type SerializedChatTab = {
  changeId?: string;
  changeTurn?: number;
  hasChangeHistory?: boolean;
  pluginChat?: { key: string; id: string };
  id: string;
  title?: string;
  color: string | null;
  pinned: boolean;
  activeAgent: AgentId;
  pendingSwitch?: AgentId | null;
  selections?: Partial<Record<AgentId, AgentSelection>>;
  permissions: Record<AgentId, PermissionMode>;
  interactionMode?: 'default' | 'plan';
  messages: ChatMessage[];
  usage?: { tokens: number; window: number } | null;
  historyStart?: number;
  sourceSessionId?: string;
  codexResume?: CodexResume | null;
  agentSessions?: Partial<Record<AgentId, AgentSessionRef>>;
};

type SerializedGroupPayload = {
  workspacePath?: string;
  activeTabId: string;
  tabs: SerializedChatTab[];
};

function serializeGroup(group: WorkbenchGroup, workspacePath: string): SerializedGroupPayload {
  const tabs: SerializedChatTab[] = [];
  for (const tab of group.tabs) {
    if (tab.kind !== 'chat') continue;
    tabs.push({
      id: tab.id,
      ...(tab.pluginChat ? { pluginChat: tab.pluginChat } : {}),
      ...(tab.title ? { title: tab.title } : {}),
      color: tab.color ?? null,
      pinned: tab.pinned ?? false,
      activeAgent: tab.session.activeAgent,
      pendingSwitch: tab.session.pendingSwitch,
      selections: tab.session.selections,
      permissions: tab.session.permissions,
      interactionMode: tab.session.interactionMode,
      changeId: tab.session.changeId,
      changeTurn: tab.session.changeTurn,
      hasChangeHistory: tab.session.hasChangeHistory,
      messages: tab.session.messages.slice(-80),
      usage: tab.session.usage,
      historyStart: Math.max(0, tab.session.historyStart - Math.max(0, tab.session.messages.length - 80)),
      ...(tab.session.sourceSessionId ? { sourceSessionId: tab.session.sourceSessionId } : {}),
      ...(tab.session.codexResume ? { codexResume: tab.session.codexResume } : {}),
      agentSessions: tab.session.agentSessions,
    });
  }
  return {
    workspacePath,
    activeTabId: group.activeTabId ?? tabs[0]?.id ?? '',
    tabs,
  };
}

function readAgentSessions(value: unknown): Partial<Record<AgentId, AgentSessionRef>> {
  if (!value || typeof value !== 'object') return {};
  const result: Partial<Record<AgentId, AgentSessionRef>> = {};
  for (const id of AGENT_ORDER) {
    const row = (value as Record<string, unknown>)[id];
    if (!row || typeof row !== 'object') continue;
    const entry = row as Record<string, unknown>;
    if (
      entry['agent'] !== id ||
      !['id', 'workspace', 'profile'].every((key) => typeof entry[key] === 'string' && entry[key] !== '')
    )
      continue;
    result[id] = {
      agent: id,
      id: entry['id'] as string,
      workspace: entry['workspace'] as string,
      profile: entry['profile'] as string,
    };
  }
  return result;
}

function loadSerializedGroup(storageKey: string): SerializedGroupPayload | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record['tabs']) || record['tabs'].length === 0) return null;
    const transfer = storageKey.startsWith(TRANSFER_STORAGE_PREFIX);
    if ((transfer || 'workspacePath' in record) && typeof record['workspacePath'] !== 'string') return null;
    const tabs: SerializedChatTab[] = [];
    const tabIds = new Set<string>();
    for (const entry of record['tabs']) {
      if (!entry || typeof entry !== 'object') continue;
      const t = entry as Record<string, unknown>;
      // A retired provider must not take the user's conversation with it.
      const legacy = t['activeAgent'] === 'cursor';
      const agent = legacy ? 'pi' : AGENT_ORDER.find((id) => id === t['activeAgent']);
      if (!agent) continue;
      const savedId = typeof t['id'] === 'string' && !tabIds.has(t['id']) ? t['id'] : '';
      if (transfer && !savedId) return null;
      const id = savedId || newId();
      tabIds.add(id);
      const history = readStoredHistory(t['messages'], t['historyStart'], transfer);
      // A transfer acknowledgement lets the source close its tabs. If a
      // message is unreadable, leave the complete group in the source window.
      if (transfer && (!Array.isArray(t['messages']) || history.messages.length !== t['messages'].length)) return null;
      const savedPermissions = t['permissions'] as Record<string, unknown> | undefined;
      tabs.push({
        id,
        ...(typeof t['title'] === 'string' && t['title'] ? { title: t['title'] } : {}),
        color: typeof t['color'] === 'string' ? t['color'] : null,
        ...(t['pluginChat'] &&
        typeof t['pluginChat'] === 'object' &&
        typeof (t['pluginChat'] as Record<string, unknown>)['key'] === 'string' &&
        typeof (t['pluginChat'] as Record<string, unknown>)['id'] === 'string'
          ? { pluginChat: t['pluginChat'] as { key: string; id: string } }
          : {}),
        pinned: t['pinned'] === true,
        activeAgent: agent,
        pendingSwitch: AGENT_ORDER.find((id) => id === t['pendingSwitch']) ?? null,
        interactionMode: t['interactionMode'] === 'plan' ? 'plan' : 'default',
        selections: readStoredSelections(t['selections']),
        // A restored chat predates the current defaults. Only restore permissions it actually saved.
        permissions: perAgent((id) => chatPermissionMode(id, savedPermissions?.[id])),
        ...history,
        ...(typeof t['changeId'] === 'string' && t['changeId'] && t['changeId'].length <= 1024
          ? { changeId: t['changeId'] }
          : {}),
        ...(typeof t['changeTurn'] === 'number' && Number.isSafeInteger(t['changeTurn']) && t['changeTurn'] >= 0
          ? { changeTurn: t['changeTurn'] }
          : {}),
        hasChangeHistory: t['hasChangeHistory'] === true,
        usage:
          t['usage'] &&
          typeof t['usage'] === 'object' &&
          typeof (t['usage'] as Record<string, unknown>)['tokens'] === 'number' &&
          typeof (t['usage'] as Record<string, unknown>)['window'] === 'number'
            ? {
                tokens: (t['usage'] as Record<string, number>)['tokens']!,
                window: (t['usage'] as Record<string, number>)['window']!,
              }
            : null,
        ...(typeof t['sourceSessionId'] === 'string' ? { sourceSessionId: t['sourceSessionId'] } : {}),
        codexResume: storedCodexResume(t['codexResume'], t['sourceSessionId']),
        agentSessions: readAgentSessions(t['agentSessions']),
      });
    }
    if (tabs.length === 0 || (transfer && tabs.length !== record['tabs'].length)) return null;
    const activeTabId =
      typeof record['activeTabId'] === 'string' && tabs.some((t) => t.id === record['activeTabId'])
        ? record['activeTabId']
        : tabs[0]!.id;
    return {
      ...(typeof record['workspacePath'] === 'string' ? { workspacePath: record['workspacePath'] } : {}),
      activeTabId,
      tabs,
    };
  } catch {
    return null;
  }
}

const DEFAULT_PREFERENCES: SavedPreferences = {
  voice: voicePreferences(null),
  theme: 'light',
  themeMode: 'light',
  themeStyle: 'liquid-glass',
  transparencyEffects: true,
  sidebarWidth: 280,
  rightSidebarWidth: 350,
  ...readSidebarLayout(),
  tabOrder: 'mru',
  previewTabs: true,
  confirmPinnedTabClose: true,
  confirmRunningClose: true,
  showContinueInTerminalButton: true,
  defaultAgent: 'pi',
  agentPrefs: readAgentPreferences(null),
  chatFontSize: DEFAULT_CHAT_FONT_SIZE,
  chatWidth: 'comfortable',
  quickCommands: [],
};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const isNarrowViewport = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;
const isCompactDesktop = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1179px)').matches;
const systemTheme = (): Theme => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const newId = () => crypto.randomUUID();
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const emptyWorkspace = (): Workspace => ({
  path: '',
  recent: [],
  branch: '',
  detached: false,
  branches: [],
  files: [],
  changes: [],
  gitWarning: '',
});

function normalizeWorkspace(workspace: Workspace): Workspace {
  return {
    ...workspace,
    recent: Array.isArray(workspace.recent) ? workspace.recent : [],
    branches: Array.isArray(workspace.branches) ? workspace.branches : [],
    files: Array.isArray(workspace.files) ? workspace.files : [],
    changes: Array.isArray(workspace.changes) ? workspace.changes : [],
  };
}

const emptyConversation = (): Conversation => ({
  changeId: newId(),
  changeTurn: 0,
  hasChangeHistory: false,
  startedAt: Date.now(),
  planning: undefined,
  coordinatorTarget: undefined,
  approval: null,
  runningPermission: null,
  runtimeCommands: null,
  pickedSkills: [],
  resumeQuery: null,
  messages: [],
  codexResume: null,
  agentSessions: {},
  runtimeModels: {},
  configWarnings: [],
  loadingHistory: false,
  draft: '',
  attachments: [],
  replyTarget: null,
  interactionMode: 'default',
  usage: null,
  historyStart: 0,
});

// Rebase temporarily detaches HEAD at each stop. Keep the original branch's
// panes, draft and navigation together until it finishes or is aborted.
const workspaceKey = (w: Workspace) => {
  const branch = w.detached && w.operation?.kind === 'rebase' ? w.operation.branch : '';
  return JSON.stringify([w.path, branch || w.branch, branch ? false : w.detached, ...(isRemote ? [remoteID] : [])]);
};

function loadPreferences(): SavedPreferences {
  const prefs = { ...DEFAULT_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(SHELL_STORAGE_KEY);
    if (!raw) return prefs;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return prefs;
    const record = value as Record<string, unknown>;
    prefs.voice = voicePreferences(record['voice']);
    if (record['theme'] === 'dark' || record['theme'] === 'light') prefs.theme = record['theme'];
    const mode = record['themeMode'];
    prefs.themeMode = mode === 'system' || mode === 'light' || mode === 'dark' ? mode : prefs.theme;
    prefs.theme = prefs.themeMode === 'system' ? systemTheme() : prefs.themeMode;
    if (isThemeStyle(record['themeStyle'])) prefs.themeStyle = record['themeStyle'];
    if (typeof record['transparencyEffects'] === 'boolean') prefs.transparencyEffects = record['transparencyEffects'];
    if (typeof record['sidebarWidth'] === 'number' && Number.isFinite(record['sidebarWidth'])) {
      prefs.sidebarWidth = clamp(record['sidebarWidth'], LEFT_MIN, LEFT_MAX);
    }
    if (typeof record['rightSidebarWidth'] === 'number' && Number.isFinite(record['rightSidebarWidth'])) {
      prefs.rightSidebarWidth = clamp(record['rightSidebarWidth'], RIGHT_MIN, RIGHT_MAX);
    }
    Object.assign(prefs, readSidebarLayout(record));
    if (record['tabOrder'] === 'sequential') prefs.tabOrder = 'sequential';
    if (record['previewTabs'] === false) prefs.previewTabs = false;
    if (typeof record['confirmPinnedTabClose'] === 'boolean') {
      prefs.confirmPinnedTabClose = record['confirmPinnedTabClose'];
    }
    if (typeof record['confirmRunningClose'] === 'boolean') {
      prefs.confirmRunningClose = record['confirmRunningClose'];
    }
    if (typeof record['showContinueInTerminalButton'] === 'boolean') {
      prefs.showContinueInTerminalButton = record['showContinueInTerminalButton'];
    }
    if (typeof record['defaultAgent'] === 'string' && AGENT_ORDER.includes(record['defaultAgent'] as AgentId)) {
      prefs.defaultAgent = record['defaultAgent'] as AgentId;
    }
    prefs.agentPrefs = readAgentPreferences(record['agentPrefs']);
    if (!prefs.agentPrefs.overrides[prefs.defaultAgent].enabled) {
      prefs.defaultAgent = AGENT_ORDER.find((id) => prefs.agentPrefs.overrides[id].enabled) ?? 'pi';
    }
    if (typeof record['chatFontSize'] === 'number' && Number.isFinite(record['chatFontSize'])) {
      prefs.chatFontSize = clamp(Math.round(record['chatFontSize']), MIN_CHAT_FONT_SIZE, MAX_CHAT_FONT_SIZE);
    }
    if (record['chatWidth'] === 'comfortable' || record['chatWidth'] === 'wide' || record['chatWidth'] === 'full') {
      prefs.chatWidth = record['chatWidth'];
    }
    prefs.quickCommands = readQuickCommands(record['quickCommands'], AGENT_ORDER);
  } catch {
    // Ignore unreadable preferences and keep defaults.
  }
  return prefs;
}

function savePreferences(prefs: SavedPreferences) {
  try {
    window.localStorage.setItem(SHELL_STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

function insertTab(
  tabs: readonly WorkbenchTab[],
  tab: WorkbenchTab,
  anchorTabId: string | null,
  side: SplitSide,
): WorkbenchTab[] {
  const next = tabs.filter((row) => row.id !== tab.id);
  const pinnedEnd = next.filter((row) => row.pinned).length;
  const anchor = next.findIndex((row) => row.id === anchorTabId);
  const requested = anchor < 0 ? next.length : anchor + (side === 'after' ? 1 : 0);
  const index = tab.pinned ? Math.min(requested, pinnedEnd) : Math.max(requested, pinnedEnd);
  next.splice(index, 0, tab);
  return next;
}

function selectGroupTab(group: WorkbenchGroup, tabs: WorkbenchTab[], activeTabId: string | null): WorkbenchGroup {
  const ids = new Set(tabs.map((tab) => tab.id));
  const current = group.activeTabId;
  const recentTabIds = group.recentTabIds.filter((id) => ids.has(id) && id !== current && id !== activeTabId);
  if (current && current !== activeTabId && ids.has(current)) recentTabIds.push(current);
  if (activeTabId) recentTabIds.push(activeTabId);
  return { ...group, tabs, activeTabId, recentTabIds, launcher: !tabs.length && !!group.launcher && !group.tabs.length };
}

function activeAfterRemoval(group: WorkbenchGroup, tabs: WorkbenchTab[]): string | null {
  const ids = new Set(tabs.map((tab) => tab.id));
  const current = group.activeTabId;
  if (current && ids.has(current)) return current;
  for (let i = group.recentTabIds.length - 1; i >= 0; i--) {
    const recent = group.recentTabIds[i];
    if (recent && ids.has(recent)) return recent;
  }
  const index = group.tabs.findIndex((tab) => tab.id === current);
  return (group.tabs.slice(index + 1).find((tab) => ids.has(tab.id)) ?? tabs.at(-1))?.id ?? null;
}

function allGroups(node: WorkbenchNode, groups: WorkbenchGroup[] = []): WorkbenchGroup[] {
  if (node.kind === 'group') {
    groups.push(node.group);
  } else {
    allGroups(node.first, groups);
    allGroups(node.second, groups);
  }
  return groups;
}

function findGroup(node: WorkbenchNode, groupId: string): WorkbenchGroup | null {
  if (node.kind === 'group') return node.group.id === groupId ? node.group : null;
  return findGroup(node.first, groupId) ?? findGroup(node.second, groupId);
}

function mapGroupNode(node: WorkbenchNode, groupId: string, fn: (group: WorkbenchGroup) => WorkbenchGroup): WorkbenchNode {
  if (node.kind === 'group') {
    if (node.group.id !== groupId) return node;
    const group = fn(node.group);
    return group === node.group ? node : { kind: 'group', group };
  }
  const first = mapGroupNode(node.first, groupId, fn);
  const second = mapGroupNode(node.second, groupId, fn);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

// This tree indexes project-owned content only. Screen geometry lives in PaneGrid.
function groupTree(groups: WorkbenchGroup[]): WorkbenchNode {
  if (groups.length === 1) return { kind: 'group', group: groups[0]! };
  const middle = Math.floor(groups.length / 2);
  return {
    kind: 'split',
    id: newId(),
    direction: 'row',
    ratio: 0.5,
    first: groupTree(groups.slice(0, middle)),
    second: groupTree(groups.slice(middle)),
  };
}

function removeLeaf(node: WorkbenchNode, groupId: string): { node: WorkbenchNode | null; removed: boolean } {
  if (node.kind === 'group') return node.group.id === groupId ? { node: null, removed: true } : { node, removed: false };
  const left = removeLeaf(node.first, groupId);
  if (left.removed) return { node: left.node ? { ...node, first: left.node } : node.second, removed: true };
  const right = removeLeaf(node.second, groupId);
  if (right.removed) return { node: right.node ? { ...node, second: right.node } : node.first, removed: true };
  return { node, removed: false };
}

function firstGroupId(node: WorkbenchNode): string {
  return node.kind === 'group' ? node.group.id : firstGroupId(node.first);
}

const countGroups = (node: WorkbenchNode): number => allGroups(node).length;

export function sendBlock(
  state: Pick<ChatState, 'workspaceBusy' | 'catalogBusy' | 'workspace' | 'available' | 'loadingHistory' | 'externalSendBlock'>,
) {
  if ('externalSendBlock' in state) return state.externalSendBlock ?? null;
  if (!isMyGo()) return '请在桌面应用中打开，浏览器预览无法访问本机项目和模型。';
  if (remoteOffline()) return '主机离线，消息未发送，请在重连后再试';
  if (state.loadingHistory) return '正在读取完整会话，请稍候';
  if (state.workspaceBusy || state.catalogBusy) return isRemote ? '正在读取主机环境，请稍候' : '正在读取本机环境，请稍候';
  if (!state.workspace.path) return '请先选择项目文件夹';
  if (!state.available.length)
    return isRemote ? '未发现可用模型，请检查主机上的智能体配置' : '未发现可用模型，请检查本机智能体配置并刷新模型列表';
  return null;
}

export function canSendImage(
  state: Pick<
    ChatState,
    'draft' | 'attachments' | 'replyTarget' | 'pickedSkills' | 'planning' | 'coordinatorTarget' | 'editingQueueId'
  >,
  original?: Attachment | null,
) {
  return (
    !state.draft.trim() &&
    !state.replyTarget &&
    !state.pickedSkills.length &&
    !state.attachments.some((item) => item !== original) &&
    !state.planning &&
    !state.coordinatorTarget &&
    !state.editingQueueId
  );
}

export function chatActivity(session: SessionState) {
  if (session.approval) return 'waiting';
  if (session.isWorking) return 'working';
  return session.queue.some((item) => item.failure) || session.messages.at(-1)?.failed ? 'failed' : 'done';
}

export function tabTitle(tab: WorkbenchTab): string {
  if (tab.kind === 'file') return tab.title;
  if (tab.kind === 'terminal') return tab.title || '终端';
  if (tab.title?.trim()) return tab.title.trim();
  const session = tab.session;
  const firstUser = session.messages.find((message) => message.role === 'user' && message.markdown.trim());
  if (firstUser) {
    const line =
      firstUser.markdown
        .split('\n')
        .find((row) => row.trim())
        ?.trim() ?? '';
    const clean = line
      .replace(/[#>*`_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean) return clean.length > 24 ? `${clean.slice(0, 24)}…` : clean;
  }
  const agent = session.pendingSwitch ?? session.activeAgent;
  return `${AGENT_NAMES[agent]} 对话`;
}

function createChatStore() {
  let nativeSaveTimer: number | undefined;
  let nativeCacheOwned = false;
  try {
    nativeCacheOwned = JSON.parse(localStorage.getItem(CONVERSATIONS_STORAGE_KEY) || '{}').nativeSessionsCache === true;
  } catch {
    /* Ignore invalid cache. */
  }
  function saveNativeConversations() {
    if (nativeSaveTimer !== undefined) window.clearTimeout(nativeSaveTimer);
    nativeSaveTimer = undefined;
    const wb = activeWorkbench();
    const group = findGroup(wb.root, wb.activeGroupId);
    if (!model.workspace.path || !group) return;
    const hasNative = group.tabs.some(
      (tab) => tab.kind === 'chat' && (tab.session.hasChangeHistory || Object.keys(tab.session.agentSessions).length > 0),
    );
    try {
      if (hasNative) {
        localStorage.setItem(
          CONVERSATIONS_STORAGE_KEY,
          JSON.stringify({ ...serializeGroup(group, model.workspace.path), nativeSessionsCache: true }),
        );
        nativeCacheOwned = true;
      } else if (nativeCacheOwned) {
        localStorage.removeItem(CONVERSATIONS_STORAGE_KEY);
        nativeCacheOwned = false;
      }
    } catch {
      /* Keep the live conversation if local storage is full. */
    }
  }

  let pluginTheme: Theme | null = null;
  const draftPrefix = hostStorageKey('work:session-draft:v2:');
  const savedDrafts = createChatDrafts(() => window.localStorage, draftPrefix, DRAFTS_STORAGE_KEY, {
    check: recovery.check,
    report: (error) => queueMicrotask(() => notifyToast(recoveryError(error))),
  });
  const snapshots = createEditorSnapshots((message) => queueMicrotask(() => notifyToast(message)));
  function snapshotFile(tab: FileTabState, immediate = false) {
    const scope = tab.editorScope;
    if (!scope || tab.draft === undefined) return snapshots.clear(tab);
    const read = () => ({
      kind: 'file' as const,
      scope: recoveryScope(scope.workspace),
      identity: scope.identity,
      object: tab.path,
      base: tab.content,
      text: tab.draft ?? '',
      version: tab.diskVersion ?? '',
    });
    if (immediate) snapshots.write(tab, read());
    else snapshots.schedule(tab, read);
  }
  function loadCommit(wb: Workbench, scope: string) {
    try {
      const rows = recovery.list().filter((r) => r.scope === scope && r.kind === 'commit');
      if (rows.length === 1 && rows[0]) {
        wb.commitDraft = rows[0].text;
        snapshots.bind(wb, rows[0].revision);
      }
      if (rows.length > 1) queueMicrotask(() => notifyToast('发现多个提交草稿，请在活动 → 草稿与恢复中选择'));
    } catch (e) {
      queueMicrotask(() => notifyToast(recoveryError(e)));
    }
  }
  function updateCommit(wb: Workbench, value: string, scope: string) {
    if (!value) {
      delete wb.commitDraft;
      snapshots.clear(wb);
      return;
    }
    wb.commitDraft = value;
    snapshots.schedule(wb, () => ({ kind: 'commit', scope, identity: '', object: 'Git', base: '', text: value }));
  }
  let draftOwner: string | undefined;
  const drafts = createDraftBuffer(savedDrafts.save);
  const draftTargets = new WeakMap<SessionState, DraftTarget>();
  const queuedDrafts = new Map<string, DraftTarget[]>();

  const sessionOwners = new WeakMap<SessionState, WorkspaceEntry>();
  function draftTarget(session: SessionState, workspace = sessionOwners.get(session)?.workspace ?? model.workspace) {
    let target = draftTargets.get(session);
    if (!target) {
      target = { id: newId(), scope: workspace.path ? workspaceKey(workspace) : '', revision: '', agent: '', source: '' };
      draftTargets.set(session, target);
    }
    if (!target.scope && workspace.path) target.scope = workspaceKey(workspace);
    target.agent = targetAgent(session);
    target.source = session.sourceSessionId ?? '';
    return target;
  }

  function saveWorkspaceDraft(session: SessionState, text: string, workspace?: Workspace) {
    drafts.write(draftTarget(session, workspace), text);
  }

  // Detach the exact saved revision. The user can immediately type a new
  // draft, including identical text, while this request awaits confirmation.
  function holdDraft(session: SessionState, item: QueuedMessage) {
    drafts.flush();
    const target = draftTarget(session);
    if (!target.revision && session.draft) savedDrafts.save(target, session.draft);
    if (target.revision) queuedDrafts.set(item.id, [target]);
    draftTargets.delete(session);
  }

  function forgetQueuedDraft(item: QueuedMessage) {
    for (const target of queuedDrafts.get(item.id) ?? []) savedDrafts.save(target, '');
    queuedDrafts.delete(item.id);
  }

  const preferences = loadPreferences();
  const shared = {
    theme: preferences.theme,
    themeMode: preferences.themeMode,
    themeStyle: preferences.themeStyle,
    transparencyEffects: preferences.transparencyEffects,
    pinnedTabClose: null as { groupId: string; tabId: string; title: string } | null,
    dirtyFileClose: null as DirtyFileClose | null,
    bulkTabClose: null as BulkTabClose | null,
    runningTabClose: null as RunningTabClose | null,
    tabOrder: preferences.tabOrder,
    previewTabs: preferences.previewTabs,
    confirmPinnedTabClose: preferences.confirmPinnedTabClose,
    confirmRunningClose: preferences.confirmRunningClose,
    voice: preferences.voice,
    showContinueInTerminalButton: preferences.showContinueInTerminalButton,
    defaultAgent: preferences.defaultAgent,
    agentPrefs: preferences.agentPrefs,
    cliRows: [] as AgentCLI[],
    cliChecking: false,
    cliUpdating: null as AgentId | null,
    cliError: '',
    unavailable: [] as AgentId[],
    agentAvailability: [] as AgentAvailability[],
    handoffRequest: null as ShellState['handoffRequest'],
    orchestration: null as WorkerSeed | null,
    sidebarBody: 'workspaces' as SidebarBody,
    pluginTaskClose: null as PluginTaskBinding | null,
    automationPage: null as ShellState['automationPage'],
    pluginPage: null as ShellState['pluginPage'],
    settingsOpen: false,
    settingsSection: 'general' as SettingsSectionId,
    settingsProjectPath: null as string | null,
    settingsTarget: null as string | null,
    workspace: emptyWorkspace(),
    workspaceBusy: false,
    workspaceDetailsBusy: false,
    gitBusy: false,
    catalogBusy: false,
    catalogWarning: '',
    available: [] as AgentId[],
    catalog: perAgent<Model[]>(() => []),
    sidebarOpen: !isNarrowViewport(),
    sidebarWidth: preferences.sidebarWidth,
    rightSidebarOpen: !isCompactDesktop(),
    rightSidebarWidth: preferences.rightSidebarWidth,
    leftSidebarView: preferences.leftSidebarView,
    rightSidebarTab: preferences.rightSidebarTab,
    explorerRoute: null as ExplorerRoute | null,
    conversationPreview: null as ConversationPreview | null,
    sidebarReveal: 0,
    sessionHistory: [] as SessionRecord[],
    sessionHistoryDepth: null as VaultDepth | null,
    sessionHistoryBusy: false,
    sessionHistoryError: false,
    sessionHistoryUpdatedAt: null as number | null,
    chatAppearance: {
      fontSize: preferences.chatFontSize,
      width: preferences.chatWidth,
    } as ChatAppearanceSettings,
    quickCommands: preferences.quickCommands,
    toast: null as ToastState | null,
    revision: 0,
  };

  type TabEntry = { workspaceKey: string; groupId: string; tabId: string | null };
  type NavEntry = TabEntry | { automation: AutomationLocation } | { plugin: PluginPageTarget };
  let hydrated = !isMyGo();
  const navHistory: NavEntry[] = [];
  const pluginPageSessions = new Map<string, string>();
  let navIndex = -1;
  let applyingNav = false;

  type StoreModel = typeof shared & { entries: Record<string, WorkspaceEntry>; activeKey: string };

  function defaultPreferredAgent(): AgentId {
    if (model.available.includes(model.defaultAgent)) return model.defaultAgent;
    if (model.available.includes('pi')) return 'pi';
    return model.available[0] ?? model.defaultAgent ?? 'pi';
  }

  function preferredLaunchAgent(requested?: AgentId): AgentId {
    // CLI discovery runs after startup. A missing chat model does not mean
    // the configured terminal agent is unavailable.
    if (
      !requested &&
      agentSurface(model.agentPrefs, model.defaultAgent) === 'terminal' &&
      !model.cliRows.some((row) => row.agent === model.defaultAgent)
    )
      return model.defaultAgent;
    const choices = launchAgents(model.agentPrefs, model.available, model.cliRows);
    return requested ?? (choices.includes(model.defaultAgent) ? model.defaultAgent : (choices[0] ?? model.defaultAgent));
  }

  function newChatPermissions() {
    return perAgent((id) => agentPermission(model.agentPrefs, id));
  }

  function makeSession(previous?: SessionState | null, preferredAgent?: AgentId): SessionState {
    const preferred = preferredAgent ?? defaultPreferredAgent();
    const activeAgent = model.available.includes(preferred) ? preferred : (model.available[0] ?? preferred);
    return {
      ...emptyConversation(),
      activeAgent,
      selections: perAgent((id) => newAgentSelection(model.agentPrefs, id, model.catalog[id], previous?.selections[id])),
      permissions: newChatPermissions(),
      pendingSwitch: null,
      switching: false,
      isWorking: false,
      isStopping: false,
      queue: [],
      editingQueueId: null,
      pendingOptionIds: [],
      pickerRequest: null,
      notices: [],
      suggestionIndex: 0,
      draftVersion: 0,
      findOpen: false,
      findQuery: '',
      revealLatestVersion: 0,
      mcpTrayOpen: false,
      mcpTrayOpens: 0,
      sourceSessionId: null,
    };
  }

  function newChatTab(previous?: SessionState | null, agent?: AgentId): ChatTabState {
    return { id: newId(), kind: 'chat', color: null, pinned: false, session: makeSession(previous, agent) };
  }

  function newTerminalTab(options?: Parameters<ShellActions['openTerminalTab']>[0]): TerminalTabState {
    const targetPath = options?.workspacePath ?? model.workspace.path;
    const agent = options?.agent ?? null;
    const sessionId = options?.sessionId ?? null;
    const modelId = options?.model ?? null;
    const repo = (options?.initialDirectory || targetPath).split(/[\\/]/).filter(Boolean).pop() || '终端';
    const defaultTitle = (() => {
      if (options?.title?.trim()) return options.title.trim();
      if (agent === 'pi') return `π - ${repo}`;
      if (agent) return AGENT_NAMES[agent] + ' - ' + repo;
      return repo;
    })();
    const command = (() => {
      if (options?.command?.trim()) return options.command.trim();
      if (!agent) return '';
      if (options?.agentArgs !== undefined) return agentCommandPreview(model.agentPrefs, agent);
      const quote = windowsHost
        ? (a: string) => "'" + a.replaceAll("'", "''") + "'"
        : (a: string) => "'" + a.replaceAll("'", "'\\''") + "'";
      const spec = agentSpec(agent);
      const args = [...(spec?.terminalArgs ?? [])];
      const resumeId = options?.agentSession?.id ?? sessionId;
      if (resumeId && spec?.resumeFlag) args.push(spec.resumeFlag, quote(resumeId));
      else if (modelId && spec?.modelFlag) args.push(spec.modelFlag, quote(modelId));
      const line = [spec?.cli ?? agent, ...args].join(' ');
      if (!targetPath) return line;
      return windowsHost
        ? 'Set-Location -LiteralPath ' + quote(targetPath) + '; if ($?) { ' + line + ' }'
        : 'cd ' + quote(targetPath) + ' && ' + line;
    })();
    const pane: TerminalPaneState = {
      id: newId(),
      title: defaultTitle,
      agent,
      sessionId,
      ...(options?.agentSession ? { agentSession: options.agentSession } : {}),
      model: modelId,
      workspacePath: targetPath,
      ...(options?.initialDirectory ? { initialDirectory: options.initialDirectory } : {}),
      command,
      ...(options?.agentArgs ? { agentArgs: options.agentArgs } : {}),
      ...(options?.command?.trim() && !agent ? { launchCommand: options.command.trim() } : {}),
      ...(options?.startupCommand && !agent ? { startupCommand: options.startupCommand } : {}),
      ...(options?.handoff && agent
        ? {
            launchOptions: { effort: options.handoff.effort, fast: options.handoff.fast },
            handoff: { prompt: options.handoff.prompt, status: 'waiting' as const },
          }
        : {}),
      ...(options?.pluginRequest ? { pluginRequest: options.pluginRequest } : {}),
      ptyId: options?.attachedPty ?? null,
      status: options?.attachedPty ? 'running' : 'starting',
      error: '',
    };
    const tab: TerminalTabState = {
      id: newId(),
      kind: 'terminal',
      title: defaultTitle,
      agent,
      command,
      pane,
    };
    return tab;
  }

  function newGroup(tab?: WorkbenchTab): WorkbenchGroup {
    return { id: newId(), tabs: tab ? [tab] : [], activeTabId: tab?.id ?? null, recentTabIds: tab ? [tab.id] : [] };
  }

  const sleepingChats = new WeakSet<SessionState>();
  const starterSessions = new WeakSet<SessionState>();
  // An automatic blank tab is a placeholder until the user starts or customizes a chat.
  function isUntouchedStarter({ session, pinned, title, color }: ChatTabState) {
    return (
      starterSessions.has(session) &&
      !pinned &&
      !title &&
      !color &&
      !session.sourceSessionId &&
      !session.isWorking &&
      !session.messages.length &&
      !session.queue.length &&
      !session.draft &&
      !session.attachments.length &&
      !session.replyTarget &&
      !session.draftVersion
    );
  }

  function newWorkbench(previous?: SessionState | null, empty = false): Workbench {
    const starter = empty ? undefined : newChatTab(previous);
    if (starter) starterSessions.add(starter.session);
    const group = newGroup(starter);
    return { root: { kind: 'group', group }, activeGroupId: group.id, rememberedEmpty: empty };
  }

  // Resolve the default surface after draft recovery, which can replace the
  // automatic placeholder with a conversation the user needs to keep.
  function applyStarterSurface(workbench: Workbench, workspace: Workspace) {
    const group = firstGroup(workbench.root);
    const starter = group?.tabs.find((tab): tab is ChatTabState => tab.kind === 'chat' && isUntouchedStarter(tab));
    if (!group || !starter) return false;
    const agent = preferredLaunchAgent();
    if (agentSurface(model.agentPrefs, agent) !== 'terminal') return false;
    const tab = newTerminalTab({ workspacePath: workspace.path, agent, agentArgs: terminalAgentArgs(model.agentPrefs, agent) });
    starterSessions.delete(starter.session);
    workbench.root = mapGroupNode(workbench.root, group.id, () =>
      selectGroupTab(
        group,
        group.tabs.map((row) => (row === starter ? tab : row)),
        group.activeTabId === starter.id ? tab.id : group.activeTabId,
      ),
    );
    return true;
  }

  // Legacy saves store many chats in one group. Keep the selected group's
  // identity for history, but give each restored conversation its own pane.
  function separateRestoredChats(wb: Workbench) {
    if (wb.root.kind !== 'group') return;
    const { group } = wb.root;
    if (group.tabs.length < 2 || !group.tabs.every((tab) => tab.kind === 'chat')) return;
    const panes = group.tabs.map((tab) => (tab.id === group.activeTabId ? selectGroupTab(group, [tab], tab.id) : newGroup(tab)));
    wb.root = groupTree(panes);
    wb.restoredPanes = panes.map((pane) => pane.id);
  }

  function recoverDrafts(workspace: Workspace, wb: Workbench) {
    const group = firstGroup(wb.root);
    if (!group || !workspace.path) return false;
    const saved = savedDrafts.load(workspace.path, workspaceKey(workspace));
    if (!saved.length) return false;
    const tabs = group.tabs.filter((tab) => tab.kind !== 'chat' || !isUntouchedStarter(tab));
    const current = tabs.find((tab) => tab.id === group.activeTabId);
    let last: ChatTabState | undefined;
    for (const [index, { text, ...target }] of saved.entries()) {
      const matching = tabs.find(
        (tab): tab is ChatTabState =>
          tab.kind === 'chat' && !tab.session.draft && !!target.source && tab.session.sourceSessionId === target.source,
      );
      const tab =
        matching ??
        newChatTab(
          null,
          AGENT_ORDER.find((id) => id === target.agent),
        );
      if (!matching) {
        // Never infer a thread or import its permissions from saved text.
        if (target.source || saved.length > 1) tab.title = saved.length > 1 ? '找回的草稿 ' + (index + 1) : '找回的草稿';
        tabs.push(tab);
      }
      draftTargets.set(tab.session, target);
      tab.session.draft = text;
      tab.session.draftVersion++;
      last = tab;
    }
    wb.root = mapGroupNode(wb.root, group.id, () => selectGroupTab(group, tabs, current?.id ?? last?.id ?? null));
    wb.rememberedEmpty = false;
    return true;
  }

  function hydrateWorkbenchPayload(payload: SerializedGroupPayload): Workbench {
    const tabs: ChatTabState[] = payload.tabs.map((saved) => {
      const session = makeSession(null, saved.activeAgent);
      session.activeAgent = saved.activeAgent;
      session.pendingSwitch = saved.pendingSwitch ?? null;
      session.interactionMode = saved.interactionMode ?? 'default';
      if (saved.selections) {
        session.selections = perAgent((id) => ({
          ...session.selections[id],
          ...saved.selections?.[id],
        }));
      }
      session.permissions = { ...saved.permissions };
      session.messages = saved.messages;
      session.changeId = saved.changeId ?? saved.sourceSessionId ?? session.changeId;
      session.changeTurn = saved.changeTurn ?? saved.messages.filter((message) => message.role === 'user').length;
      session.hasChangeHistory = !!saved.hasChangeHistory;
      session.usage = saved.usage ?? null;
      session.historyStart = Math.min(saved.historyStart ?? 0, saved.messages.length);
      session.sourceSessionId = saved.sourceSessionId ?? null;
      session.codexResume = saved.codexResume ?? null;
      session.agentSessions = saved.agentSessions ?? {};
      if (isMyGo() && model.available.length) normalizeSessionModels(session);
      return {
        id: saved.id,
        kind: 'chat',
        ...(saved.title ? { title: saved.title } : {}),
        color: saved.color,
        pinned: saved.pinned,
        ...(saved.pluginChat ? { pluginChat: saved.pluginChat } : {}),
        session,
      };
    });
    const group: WorkbenchGroup = {
      id: newId(),
      tabs,
      activeTabId: payload.activeTabId,
      recentTabIds: tabs.map((t) => t.id),
    };
    return { root: { kind: 'group', group }, activeGroupId: group.id };
  }

  const model: StoreModel = {
    ...shared,
    entries: {},
    activeKey: '',
  };
  const transferParam = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('transfer') : null;
  const startupTransferKey = transferParam ? `${TRANSFER_STORAGE_PREFIX}${transferParam}` : null;
  let initialPayload: SerializedGroupPayload | null = null;
  let startupTransferPath: string | undefined;
  if (startupTransferKey) {
    initialPayload = loadSerializedGroup(startupTransferKey);
    startupTransferPath = initialPayload?.workspacePath;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('transfer');
      window.history.replaceState(null, '', url.toString());
    } catch {
      // Ignore history errors.
    }
  }
  if (!initialPayload) {
    initialPayload = loadSerializedGroup(CONVERSATIONS_STORAGE_KEY);
  }
  if (!isMyGo()) {
    model.available = AGENT_ORDER.filter((id) => model.agentPrefs.overrides[id].enabled);
    model.catalog = {
      ...perAgent(() => [] as Model[]),
      pi: [
        {
          agent: 'pi',
          value: 'deepseek-v4.1-flash',
          label: 'DeepSeek V4.1 Flash',
          default: true,
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'high',
          fast: false,
          contextWindow: 200_000,
        },
        {
          agent: 'pi',
          value: 'a/gemini-4-neon',
          label: 'Gemini 4 Neon',
          default: false,
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'high',
          fast: false,
          contextWindow: 1_000_000,
        },
      ],
      claude: [
        {
          agent: 'claude',
          value: 'claude-sonnet-4-6',
          label: 'Claude Sonnet 4.6',
          default: true,
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'high',
          fast: false,
          contextWindow: 200_000,
        },
        {
          agent: 'claude',
          value: 'claude-opus-4-6',
          label: 'Claude Opus 4.6',
          default: false,
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'high',
          fast: false,
          contextWindow: 200_000,
        },
      ],
      codex: [
        {
          agent: 'codex',
          value: 'gpt-6.3-astra',
          label: 'gpt-6.3-astra',
          default: true,
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'low',
          fast: true,
          contextWindow: 272_000,
        },
        {
          agent: 'codex',
          value: 'gpt-5.4',
          label: 'gpt-5.4',
          default: false,
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'low',
          fast: true,
          contextWindow: 272_000,
        },
      ],
      opencode: [],
      cursor: [],
      antigravity: [
        {
          agent: 'antigravity',
          value: 'default',
          label: 'Antigravity',
          efforts: [],
          defaultEffort: '',
          default: true,
          fast: false,
          contextWindow: 0,
        },
      ],
    };
  }
  let initialWorkspace = emptyWorkspace();
  if (!isMyGo() && typeof window !== 'undefined') {
    try {
      const previewRaw = window.localStorage.getItem('work:preview-workspace:v1');
      if (previewRaw) {
        const parsed = JSON.parse(previewRaw) as Partial<Workspace>;
        if (parsed && typeof parsed.path === 'string') {
          initialWorkspace = normalizeWorkspace({
            ...emptyWorkspace(),
            ...parsed,
          });
        }
      }
    } catch {
      // Ignore malformed preview workspace seed.
    }
  }
  model.workspace = initialWorkspace;
  const initialKey = workspaceKey(initialWorkspace);
  // A native window starts with a placeholder while the host confirms its
  // selection. Keep scoped history out of the placeholder and consume it once,
  // even if its project is opened much later. A standalone preview has no host.
  function takeStartupWorkbench(workspace: Workspace) {
    if (!initialPayload) return;
    const path = initialPayload.workspacePath;
    if (path && path !== workspace.path && (isMyGo() || workspace.path)) return;
    const workbench = hydrateWorkbenchPayload(initialPayload);
    initialPayload = null;
    return workbench;
  }
  const initialWorkbench =
    takeStartupWorkbench(initialWorkspace) ?? newWorkbench(null, !initialWorkspace.path || wasEmptied(initialKey));
  if (startupTransferPath !== initialWorkspace.path && initialWorkspace.path && !initialWorkbench.rememberedEmpty)
    recoverDrafts(initialWorkspace, initialWorkbench);
  try {
    recovery.clean();
  } catch {
    /* Storage errors are reported by loadCommit. */
  }
  applyStarterSurface(initialWorkbench, initialWorkspace);
  separateRestoredChats(initialWorkbench);
  if (initialWorkspace.path) loadCommit(initialWorkbench, initialKey);
  initialWorkbench.visited = Date.now();
  model.activeKey = initialKey;
  model.entries[initialKey] = { workspace: initialWorkspace, workbench: initialWorkbench };

  function acknowledgeGroupTransfer(selectedPath: string) {
    if (!startupTransferKey || initialPayload || selectedPath !== startupTransferPath) return;
    try {
      // Acknowledge only after the restored tabs belong to the selected workspace.
      window.localStorage.removeItem(startupTransferKey);
    } catch {
      // The source keeps its tabs when acknowledgement cannot be written.
    }
    startupTransferPath = undefined;
  }

  const listeners = new Set<() => void>();
  const streams = new Map<string, ReturnType<typeof createStreamBuffer>>();
  // Each pane subscribes to its own local edits. Streaming text only
  // invalidates the transcript, leaving the editor, tabs and shell untouched.
  function channel() {
    const listeners = new Set<() => void>();
    let version = 0;
    return {
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      snapshot: () => version,
      notify() {
        version++;
        listeners.forEach((fn) => fn());
      },
    };
  }
  function sessionChannels(session: SessionState) {
    return { pane: channel(), transcript: { ...channel(), snapshot: () => session.messages } };
  }
  const localChannels = new WeakMap<SessionState, ReturnType<typeof sessionChannels>>();
  function channels(session: SessionState) {
    let state = localChannels.get(session);
    if (!state) {
      state = sessionChannels(session);
      localChannels.set(session, state);
    }
    return state;
  }
  const turnByTab = new Map<string, AbortController>();
  const drainTimerByTab = new Map<string, number>();
  const actionsByGroup = new Map<string, ChatActions>();
  const pendingGroupMoves = new Set<string>();
  let load: AbortController | undefined;
  let cliCheck: AbortController | undefined;
  let detailsLoad: AbortController | undefined;
  let workspaceRequest = 0;
  let lastDetails: { key: string; at: number } | undefined;
  let fileRouteRequest = 0;
  let fileLinkIntent = 0;
  let toastTimer: number | undefined;
  let toastUndo: { tabId?: string; run: () => void } | undefined;
  let shellSnapshot: ShellState;

  const activeEntry = (): WorkspaceEntry => {
    const entry = model.entries[model.activeKey];
    if (!entry) throw new Error('工作区状态不可用');
    return entry;
  };

  const activeWorkbench = () => activeEntry().workbench;
  let grid: PaneGrid = [];
  // These groups are window-local views of Go workers. They have no chat
  // session, ordinary send action, project serialization or CLI handoff.
  const pluginGroups = new Map<string, WorkbenchGroup>();
  let pluginFocus = '';
  let nativeFocus = '';
  const hiddenPluginTasks = new Set<string>();
  let expandedGroupId: string | null = null;

  function groupOwner(id: string) {
    const current = activeEntry();
    if (findGroup(current.workbench.root, id)) return current;
    return Object.values(model.entries).find((entry) => findGroup(entry.workbench.root, id));
  }

  function isVacant(group: WorkbenchGroup) {
    if (group.pluginTask) return false;
    if (!group.tabs.length) return true;
    const only = group.tabs[0];
    return group.tabs.length === 1 && only?.kind === 'chat' && !only.session.notices.length && isUntouchedStarter(only);
  }

  // The native selection identifies the checkout for the sidebar and tools.
  // Layout belongs to this window, so selecting a different project must not
  // replace the other columns or rebind their chat and editor subscriptions.
  function syncPanes() {
    const active = activeEntry();
    const groups = new Map<string, { group: WorkbenchGroup; workspace: Workspace; root: WorkbenchNode }>();
    for (const entry of Object.values(model.entries)) {
      const {
        workspace,
        workbench: { root },
      } = entry;
      // A checkout can have only one live branch. Keep other branches' state
      // for their next checkout without exposing it under a different HEAD.
      if (
        entry !== active &&
        (!workspace.path ||
          workspace.path === model.workspace.path ||
          !model.workspace.recent.some((row) => row.path === workspace.path && row.branch === workspace.branch))
      )
        continue;
      for (const group of allGroups(root)) {
        for (const tab of group.tabs) if (tab.kind === 'chat') sessionOwners.set(tab.session, entry);
        if (group.tabs.length || group.launcher) groups.set(group.id, { group, workspace, root });
      }
    }
    for (const [id, group] of pluginGroups) {
      groups.set(id, { group, workspace: active.workspace, root: active.workbench.root });
    }
    grid = retainPanes(grid, (id) => groups.has(id));
    const id = active.workbench.activeGroupId;
    const focused = shellSnapshot?.activeGroupId ?? id;
    const restored = active.workbench.restoredPanes;
    if (restored) {
      delete active.workbench.restoredPanes;
      // Only restore the whole batch into an empty window. A sidebar selection
      // in another project must never displace more than the focused cell.
      if (!grid.length) {
        for (const key of restored) if (groups.has(key)) grid = showPane(grid, key, id);
      }
    }
    const cells = visiblePanes(grid);
    const placeholder = groups.get(id)?.group;
    const covered = placeholder && isVacant(placeholder) && cells.some((cell) => cell.background.includes(id));
    if (nativeFocus !== id) pluginFocus = '';
    nativeFocus = id;
    if (!covered && groups.has(id) && !cells.some((cell) => cell.id === id)) {
      const empty = cells.filter((cell) => isVacant(groups.get(cell.id)!.group));
      const vacant = empty.find((cell) => cell.id === focused) ?? empty[0];
      grid = showPane(grid, id, focused, vacant?.id);
    }
    const shown = visiblePanes(grid);
    if (!shown.some((cell) => cell.id === pluginFocus)) pluginFocus = '';
    if (!pluginFocus && !shown.some((cell) => cell.id === id))
      pluginFocus = shown.find((cell) => pluginGroups.has(cell.id))?.id ?? '';
    if ((pluginFocus || id) !== expandedGroupId || shown.length < 2) expandedGroupId = null;
    return groups;
  }

  function detachPluginTask(id: string) {
    const task = pluginGroups.get(id)?.pluginTask?.task;
    if (task && !task.completedAt) hiddenPluginTasks.add(task.ref.dispatchId);
    pluginGroups.delete(id);
    grid = retainPanes(grid, (key) => key !== id);
  }

  function attachPluginTask(task: PluginTaskBinding) {
    const id = pluginPaneId(task.ref);
    if (!task.ref.dispatchId || hiddenPluginTasks.has(task.ref.dispatchId)) return false;
    const previous = pluginGroups.get(id)?.pluginTask;
    if (previous && previous.task.revision > task.revision) task = previous.task;
    const placement = allocatePluginPane(
      grid,
      id,
      (key) => {
        const group = shellSnapshot.paneGroups.get(key)?.group;
        return !!group && isVacant(group);
      },
      (key) => {
        const pluginTask = pluginGroups.get(key)?.pluginTask;
        return (
          !!pluginTask &&
          canReusePluginPane(pluginTask) &&
          model.pluginTaskClose?.ref.dispatchId !== pluginTask.task.ref.dispatchId
        );
      },
    );
    if (!placement) return false;
    grid = placement.grid;
    if (placement.replaced) {
      pluginGroups.delete(placement.replaced);
      if (pluginFocus === placement.replaced) pluginFocus = id;
    }
    hiddenPluginTasks.delete(task.ref.dispatchId);
    const pluginTask = {
      pinned: previous?.pinned ?? false,
      draft: previous?.draft ?? false,
      deliveryOpen: previous?.deliveryOpen ?? false,
      task,
    };
    pluginGroups.set(id, { id, tabs: [], recentTabIds: [], activeTabId: id, pluginTask });
    return true;
  }

  function syncPluginPanes(tasks: PluginTaskBinding[], allocate: boolean) {
    let changed = false;
    for (const task of tasks) {
      const id = pluginPaneId(task.ref);
      const group = pluginGroups.get(id);
      if (task.completedAt) hiddenPluginTasks.delete(task.ref.dispatchId);
      if (!group?.pluginTask) continue;
      const last = group.pluginTask.task;
      if (
        task.revision < last.revision ||
        (task.revision === last.revision &&
          task.ready === last.ready &&
          task.pauseable === last.pauseable &&
          task.owner === last.owner &&
          task.unclaimed === last.unclaimed &&
          task.saving === last.saving &&
          task.ref.dispatchId === last.ref.dispatchId)
      )
        continue;
      const deliveryOpen = !!group.pluginTask.deliveryOpen && last.ref.dispatchId === task.ref.dispatchId;
      pluginGroups.set(id, {
        ...group,
        pluginTask: {
          ...group.pluginTask,
          deliveryOpen,
          draft: group.pluginTask.draft && last.ref.dispatchId === task.ref.dispatchId,
          task,
        },
      });
      changed = true;
    }
    if (
      allocate &&
      !model.pluginTaskClose &&
      !expandedGroupId &&
      !model.settingsOpen &&
      !model.automationPage &&
      !model.pluginPage &&
      !model.orchestration &&
      !document.hidden
    ) {
      for (const task of tasks) {
        if (!task.ready || !task.owner || task.scheduled || pluginGroups.has(pluginPaneId(task.ref))) continue;
        if (attachPluginTask(task)) changed = true;
      }
    }
    if (changed) commit();
  }

  // Keep project ownership and layout separate. Files may share a group
  // for preview/history, while each conversation gets its own stable group.
  function attachGroup(wb: Workbench, target: string, group: WorkbenchGroup) {
    const groups = allGroups(wb.root);
    groups.splice(groups.findIndex((item) => item.id === target) + 1, 0, group);
    wb.root = groupTree(groups);
    wb.activeGroupId = group.id;
    expandedGroupId = null;
  }

  function placeConversation(wb: Workbench, target: WorkbenchGroup, tab: ChatTabState | TerminalTabState) {
    const vacancy = isVacant(target) ? target : allGroups(wb.root).find((group) => group.launcher);
    if (vacancy) {
      wb.root = mapGroupNode(wb.root, vacancy.id, (group) => selectGroupTab(group, [tab], tab.id));
      wb.activeGroupId = vacancy.id;
    } else {
      attachGroup(wb, target.id, newGroup(tab));
    }
    return wb.activeGroupId;
  }

  function splitInto(groupId: string, direction: SplitDirection, tab?: WorkbenchTab) {
    const wb = activeWorkbench();
    if (!findGroup(wb.root, groupId) || !splitOptions(grid, groupId)[direction]) return false;
    const group = tab ? newGroup(tab) : { ...newGroup(), launcher: true };
    grid = splitPane(grid, groupId, group.id, direction);
    attachGroup(wb, groupId, group);
    return true;
  }

  function firstChatSession(node: WorkbenchNode): SessionState | null {
    for (const group of allGroups(node)) {
      for (const tab of group.tabs) {
        if (tab.kind === 'chat') return tab.session;
      }
    }
    return null;
  }

  function activeChatSessionFor(groupId: string, workbench = activeWorkbench()): SessionState | null {
    const group = findGroup(workbench.root, groupId);
    if (!group) return null;
    const tab = group.tabs.find((row) => row.id === group.activeTabId);
    if (tab?.kind === 'chat') return tab.session;
    return firstChatSession(workbench.root);
  }

  function activeSessionAny(): SessionState | null {
    const workbench = activeWorkbench();
    const active = activeChatSessionFor(workbench.activeGroupId, workbench);
    return active ?? firstChatSession(workbench.root);
  }

  function resolveSession(groupId: string): SessionContext | null {
    const workbench = groupOwner(groupId)?.workbench;
    if (!workbench) return null;
    const group = findGroup(workbench.root, groupId);
    if (!group) return null;
    const tab = group.tabs.find((row) => row.id === group.activeTabId);
    if (!tab || tab.kind !== 'chat') return null;
    return { groupId, tabId: tab.id, session: tab.session };
  }

  function findChatTabById(tabId: string) {
    for (const entry of Object.values(model.entries)) {
      for (const group of allGroups(entry.workbench.root)) {
        const tab = group.tabs.find((row) => row.id === tabId);
        if (tab?.kind === 'chat') return { entry, group, tab, session: tab.session };
      }
    }
    return null;
  }

  function findFileTab(tabId: string): FileTabState | null {
    for (const entry of Object.values(model.entries)) {
      for (const group of allGroups(entry.workbench.root)) {
        const tab = group.tabs.find((row) => row.id === tabId);
        if (tab?.kind === 'file') return tab;
      }
    }
    return null;
  }

  function isSessionAlive(tabId: string): boolean {
    return findChatTabById(tabId) !== null;
  }

  function anyActivity(): boolean {
    return turnByTab.size > 0 || drainTimerByTab.size > 0;
  }

  // Only writes to this checkout need to wait. Include the gap between two
  // queued messages so a checkout cannot change underneath the next turn.
  function workspaceHasActivity(path = model.workspace.path): boolean {
    if (!anyActivity()) return false;
    return Object.values(model.entries).some(
      (entry) =>
        entry.workspace.path === path &&
        allGroups(entry.workbench.root).some((group) =>
          group.tabs.some((tab) => turnByTab.has(tab.id) || drainTimerByTab.has(tab.id)),
        ),
    );
  }

  const liveRecords = new WeakMap<ChatTabState, { messages: ChatMessage[]; record: SessionRecord }>();
  let lastHistory: SessionRecord[] | undefined;
  let lastLive: SessionRecord[] = [];
  let lastCombined: SessionRecord[] = [];
  let indexed = new Set<string>();
  function liveSessionRecords(): SessionRecord[] {
    const records: SessionRecord[] = [];
    if (lastHistory !== model.sessionHistory) indexed = new Set(model.sessionHistory.map((record) => record.id));
    for (const entry of Object.values(model.entries)) {
      const projectPath = entry.workspace.path;
      const projectName = projectPath ? projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath : '';
      for (const group of allGroups(entry.workbench.root)) {
        for (const tab of group.tabs) {
          if (tab.kind !== 'chat') continue;
          // A replay shown in a chat tab is not a second indexed conversation.
          const source = tab.session.sourceSessionId;
          if (
            source &&
            ((tab.session.codexResume && indexed.has(source)) ||
              tab.session.messages.every((msg) => msg.id.startsWith(`${source}:`)))
          )
            continue;
          const record = chatSessionRecord(tab, projectPath, projectName);
          if (record) records.push(record);
        }
      }
    }
    return records;
  }

  function mergedSessionHistory(): SessionRecord[] {
    const live = liveSessionRecords();
    if (lastHistory === model.sessionHistory && sameItems(lastLive, live)) return lastCombined;
    lastHistory = model.sessionHistory;
    lastLive = live;
    const seen = new Set(live.map((r) => r.id));
    const combined = [...live];
    for (const record of model.sessionHistory) {
      if (!seen.has(record.id)) {
        seen.add(record.id);
        combined.push(record);
      }
    }
    lastCombined = combined;
    return combined;
  }

  function pushNavigation(entry: NavEntry) {
    navHistory.splice(navIndex + 1);
    navHistory.push(entry);
    if (navHistory.length > 50) {
      // Closing a rail page must still return to the workspace after a long visit.
      const keepFirst = 'workspaceKey' in navHistory[0]! && !navHistory.some((item, i) => i > 0 && 'workspaceKey' in item);
      navHistory.splice(keepFirst ? 1 : 0, 1);
    }
    navIndex = navHistory.length - 1;
  }

  function leaveRailPages() {
    if (!model.automationPage && !model.pluginPage) return;
    model.automationPage = null;
    model.pluginPage = null;
    // Rewind to the workbench without discarding the pages in Forward.
    while (navIndex >= 0 && !('workspaceKey' in navHistory[navIndex]!)) navIndex--;
  }

  function recordNavCurrent() {
    if (applyingNav) return;
    const current = navHistory[navIndex];
    if (model.pluginPage) {
      if (!current || !('plugin' in current) || current.plugin !== model.pluginPage) pushNavigation({ plugin: model.pluginPage });
      return;
    }
    if (model.automationPage) {
      if (!current || !('automation' in current) || !sameAutomationPage(current.automation, model.automationPage)) {
        pushNavigation({ automation: model.automationPage });
      }
      return;
    }
    const wb = activeWorkbench();
    const group = findGroup(wb.root, wb.activeGroupId);
    const tabId = group?.activeTabId ?? null;
    if (!tabId && rootState(model.workspace.path, wb.root) === 'workspace') return;
    const entry: TabEntry = { workspaceKey: model.activeKey, groupId: wb.activeGroupId, tabId };
    if (
      current &&
      'workspaceKey' in current &&
      current.workspaceKey === entry.workspaceKey &&
      current.groupId === entry.groupId &&
      current.tabId === entry.tabId
    ) {
      return;
    }
    pushNavigation(entry);
  }

  function workspaceActivity() {
    const tabRecency = new Map<string, number>();
    navHistory.forEach((item, index) => {
      if ('tabId' in item && item.tabId) tabRecency.set(item.tabId, index);
    });
    const bindings = new Map<string, ResourceBinding>();
    const activity = new Map<string, WorkspaceActivity>();
    const identities = new Map<string, SessionIdentity>();
    const terminalCounts = new Map<string, { count: number; ptyIds: string[] }>();
    for (const entry of Object.values(model.entries)) {
      const { path, branch } = entry.workspace;
      if (!path) continue;
      const groups = allGroups(entry.workbench.root);
      // Sleep operates on the workspace owning these workbench tabs, across
      // all of its branch entries, not only the most recent branch.
      for (const group of groups) {
        for (const tab of group.tabs) {
          if (tab.kind === 'chat' && (tab.session.messages.length || tab.session.sourceSessionId)) {
            identities.set('live:' + tab.id, {
              local: JSON.stringify([tab.id, tab.session.messages[0]?.id]),
              source: tab.session.sourceSessionId,
            });
          }
          if (tab.kind === 'chat' && tab.session.isWorking)
            bindings.set(tab.id, { path, branch, title: tabTitle(tab), groupId: group.id, tabId: tab.id });
          if (tab.kind !== 'terminal') continue;
          const terminals = terminalCounts.get(path) ?? { count: 0, ptyIds: [] };
          terminals.count++;
          const pane = tab.pane;
          if (pane.ptyId && pane.status === 'running') {
            terminals.ptyIds.push(pane.ptyId);
            bindings.set(pane.ptyId, {
              path,
              branch,
              title: tabTitle(tab),
              groupId: group.id,
              tabId: tab.id,
              paneId: pane.id,
              canRestart: !pane.agent && !pane.launchCommand,
            });
          }
          terminalCounts.set(path, terminals);
        }
      }
      if (
        entry !== activeEntry() &&
        (path === model.workspace.path || !model.workspace.recent.some((row) => row.path === path && row.branch === branch))
      )
        continue;
      const agents: WorkspaceActivity['agents'] = [];
      const tabs: WorkspaceTabSummary[] = [];
      for (const group of groups) {
        for (const tab of group.tabs) {
          const title = tabTitle(tab);
          tabs.push({
            groupId: group.id,
            tabId: tab.id,
            kind: tab.kind,
            title,
            ...(tab.kind === 'file'
              ? {
                  file: tab.path,
                  ...(tab.draft !== undefined && (tab.diskChange || tab.saveError)
                    ? {
                        conflict:
                          tab.saveError || (tab.diskChange?.kind === 'unavailable' ? tab.diskChange.message : '磁盘内容已变更'),
                      }
                    : {}),
                }
              : tab.kind === 'chat'
                ? { agent: targetAgent(tab.session) }
                : tab.agent
                  ? { agent: tab.agent }
                  : {}),
            current: entry === activeEntry() && entry.workbench.activeGroupId === group.id && group.activeTabId === tab.id,
            recency: tabRecency.get(tab.id) ?? -1,
          });
          if (tab.kind === 'chat') {
            if (sleepingChats.has(tab.session)) continue;
            const agent = targetAgent(tab.session);
            const modelId = tab.session.selections[agent]?.model;
            agents.push({
              groupId: group.id,
              tabId: tab.id,
              agent,
              ...(modelId ? { model: resolveModelLabelFor(agent, modelId) } : {}),
              title,
              working: tab.session.isWorking,
              waiting: !!tab.session.approval,
              untouchedStarter: isUntouchedStarter(tab),
              failed: chatActivity(tab.session) === 'failed',
              sourceId: tab.session.sourceSessionId,
              unread: !!tab.session.hasUnreadReply,
              // A new draft stays reachable among indexed conversations even after focus moves.
              latest: tab.session.messages.at(-1)?.timestamp ?? (tab.session.sourceSessionId ? 0 : tab.session.startedAt),
              preview: tab.session.messages.at(-1)?.markdown.slice(0, 240) ?? '',
              hasTurn: chatSummary(tab.session.messages).hasTurn,
            });
          } else if (tab.kind === 'terminal' && tab.agent) {
            agents.push({ groupId: group.id, tabId: tab.id, agent: tab.agent, title: tabTitle(tab), working: false });
          }
        }
      }
      activity.set(path, {
        visited: entry.workbench.visited ?? 0,
        terminalCount: 0,
        ptyIds: [],
        agents,
        tabs,
        sleeping: !!entry.workbench.sleeping && !agents.length,
      });
    }
    for (const [path, { count, ptyIds }] of terminalCounts) {
      const current = activity.get(path);
      activity.set(path, { visited: 0, agents: [], tabs: [], ...current, terminalCount: count, ptyIds, sleeping: false });
    }
    return {
      sessionIdentities: reuseMap(shellSnapshot?.sessionIdentities, identities, sameFields),
      workspaceActivity: reuseMap(
        shellSnapshot?.workspaceActivity,
        activity,
        (a, b) =>
          a.visited === b.visited &&
          a.sleeping === b.sleeping &&
          a.terminalCount === b.terminalCount &&
          sameItems(a.ptyIds, b.ptyIds) &&
          sameItems(a.tabs, b.tabs, sameFields) &&
          sameItems(a.agents, b.agents, sameFields),
      ),
      resourceBindings: reuseMap(shellSnapshot?.resourceBindings, bindings, sameFields),
    };
  }

  let sidebarViewport: SidebarViewport = {
    width: typeof window === 'undefined' ? 1280 : window.innerWidth,
    rail: 40,
    activity: 0,
  };
  let sidebarPriority: 'left' | 'right' = 'right';
  let fittedSidebars = fitSidebars(model, sidebarViewport, sidebarPriority);
  const sidebarSizes: Record<'left' | 'right', SidebarSize> = {
    left: { width: fittedSidebars.sidebarWidth, maxWidth: fittedSidebars.sidebarMaxWidth },
    right: { width: fittedSidebars.rightSidebarWidth, maxWidth: fittedSidebars.rightSidebarMaxWidth },
  };
  const sidebarSizeListeners = new Set<() => void>();

  function fitSidebarSizes() {
    const next = fitSidebars(model, sidebarViewport, sidebarPriority);
    const size = (side: 'left' | 'right', width: number, maxWidth: number) => {
      const current = sidebarSizes[side];
      if (current.width === width && current.maxWidth === maxWidth) return false;
      sidebarSizes[side] = { width, maxWidth };
      return true;
    };
    const left = size('left', next.sidebarWidth, next.sidebarMaxWidth);
    const right = size('right', next.rightSidebarWidth, next.rightSidebarMaxWidth);
    fittedSidebars = next;
    return left || right;
  }

  function publishSidebarLayout() {
    const resized = fitSidebarSizes();
    const { sidebarOpen, rightSidebarOpen } = fittedSidebars;
    const visibilityChanged = sidebarOpen !== shellSnapshot.sidebarOpen || rightSidebarOpen !== shellSnapshot.rightSidebarOpen;
    if (visibilityChanged) shellSnapshot = { ...shellSnapshot, sidebarOpen, rightSidebarOpen };
    // Width-only changes update the two layout wrappers without notifying panes or lists.
    if (resized) sidebarSizeListeners.forEach((listener) => listener());
    if (visibilityChanged) listeners.forEach((listener) => listener());
  }

  function setSidebarVisibility(side: 'left' | 'right', open: boolean) {
    if (open) sidebarPriority = side;
    if (side === 'left') model.sidebarOpen = open;
    else model.rightSidebarOpen = open;
    if (open && isNarrowViewport()) {
      if (side === 'left') model.rightSidebarOpen = false;
      else model.sidebarOpen = false;
    }
  }

  function shellCopy(): ShellState {
    const entry = activeEntry();
    const { commitFailure } = entry.workbench;
    const paneGroups = syncPanes();
    const paneCount = visiblePanes(grid).length;
    const workspaceView = !hydrated
      ? 'starting'
      : paneCount
        ? 'workspace'
        : rootState(model.workspace.path, entry.workbench.root);
    return {
      workspaceView,
      ...workspaceActivity(),
      voice: model.voice,
      theme: pluginTheme ?? model.theme,
      themeMode: model.themeMode,
      themeStyle: model.themeStyle,
      transparencyEffects: model.transparencyEffects,
      workspace: model.workspace,
      workspaceBusy: model.workspaceBusy,
      workspaceDetailsBusy: model.workspaceDetailsBusy,
      gitBusy: model.gitBusy,
      commitDraft: entry.workbench.commitDraft ?? '',
      // A repair or a new staging selection invalidates the old failure's recovery target.
      commitFailure: commitFailure && commitFailure.indexVersion === model.workspace.indexVersion ? commitFailure : null,
      remoteFailure: entry.workbench.remoteFailure ?? '',
      catalogBusy: model.catalogBusy,
      catalogWarning: model.catalogWarning,
      available: model.available,
      catalog: model.catalog,
      agentAvailability: model.agentAvailability,
      launchAgents: launchAgents(model.agentPrefs, model.available, model.cliRows),
      cliRows: model.cliRows,
      cliChecking: model.cliChecking,
      cliUpdating: model.cliUpdating,
      cliError: model.cliError,
      workspaceLocked: workspaceHasActivity(),
      anyChatActive: anyActivity(),
      sidebarOpen: fittedSidebars.sidebarOpen,
      rightSidebarOpen: fittedSidebars.rightSidebarOpen,
      leftSidebarView: model.workspace.path || model.explorerRoute?.kind === 'linked' ? model.leftSidebarView : 'workspaces',
      rightSidebarTab: model.rightSidebarTab,
      explorerRoute: model.explorerRoute,
      conversationPreview: model.conversationPreview,
      sidebarReveal: model.sidebarReveal,
      // A pending selection blocks navigation without changing which history entries exist.
      canGoBack: !model.gitBusy && findNavTarget(-1) !== null,
      canGoForward: !model.gitBusy && findNavTarget(1) !== null,
      sessionHistory: mergedSessionHistory(),
      sessionHistoryDepth: model.sessionHistoryDepth,
      sessionHistoryBusy: model.sessionHistoryBusy,
      sessionHistoryError: model.sessionHistoryError,
      sessionHistoryUpdatedAt: model.sessionHistoryUpdatedAt,
      root: entry.workbench.root,
      activeGroupId: pluginFocus || entry.workbench.activeGroupId,
      expandedGroupId,
      grid,
      paneGroups,
      paneCount,
      pinnedTabClose: model.pinnedTabClose,
      dirtyFileClose: model.dirtyFileClose
        ? {
            tabId: model.dirtyFileClose.tabId,
            title: model.dirtyFileClose.title,
            hasNext: model.dirtyFileClose.remaining.length > 0,
            saving: findFileTab(model.dirtyFileClose.tabId)?.saving ?? false,
            error: findFileTab(model.dirtyFileClose.tabId)?.saveError ?? '',
          }
        : null,
      bulkTabClose: model.bulkTabClose,
      runningTabClose: model.runningTabClose,
      toast: model.toast,
      chatAppearance: model.chatAppearance,
      quickCommands: model.quickCommands,
      orchestration: model.orchestration,
      sidebarBody: model.sidebarBody,
      pluginTaskClose: model.pluginTaskClose,
      automationPage: model.automationPage,
      pluginPage: model.pluginPage,
      settingsOpen: model.settingsOpen,
      settingsSection: model.settingsSection,
      settingsProjectPath: model.settingsProjectPath,
      settingsTarget: model.settingsTarget,
      tabOrder: model.tabOrder,
      previewTabs: model.previewTabs,
      confirmPinnedTabClose: model.confirmPinnedTabClose,
      confirmRunningClose: model.confirmRunningClose,
      showContinueInTerminalButton: model.showContinueInTerminalButton,
      defaultAgent: model.defaultAgent,
      agentPrefs: model.agentPrefs,
      handoffRequest: model.handoffRequest,
      revision: model.revision,
    };
  }

  recordNavCurrent();
  shellSnapshot = shellCopy();

  type NamingTask = {
    key: string;
    worktreeId: string;
    controller: AbortController;
    proposed?: string;
    settings: ReturnType<typeof readBranchSettings>;
  };
  let namingTask: NamingTask | undefined;
  const branchPreferences = () => readSidebarPreference(branchSettingsKey, readBranchSettings);

  function suggestBranch(firstPrompt: string, assistantMessage: string) {
    const { path, branch, generatedWorktreeId: worktreeId } = model.workspace;
    if (!isMyGo() || !worktreeId || namingTask || !firstPrompt.trim()) return;
    const settings = branchPreferences();
    if (!settings.autoRenameBranchFromWork) return;
    const task: NamingTask = { key: model.activeKey, worktreeId, controller: new AbortController(), settings };
    namingTask = task;
    const { branchPrefix, branchPrefixCustom, branchNamePrompt: template } = settings;
    void AppService.suggestWorktreeBranch
      .with({ signal: task.controller.signal })({
        worktreeId,
        path,
        branch,
        firstPrompt,
        assistantMessage,
        template,
        branchPrefix,
        branchPrefixCustom,
        agent: defaultPreferredAgent(),
      })
      .then((proposed) => {
        if (namingTask !== task) return;
        if (!proposed) {
          namingTask = undefined;
          return;
        }
        task.proposed = proposed;
        commit();
      })
      .catch((cause: unknown) => {
        if (namingTask !== task) return;
        namingTask = undefined;
        if (task.key === model.activeKey) notifyToast(errorText(cause));
      });
  }

  function maybeApplyBranchName() {
    const task = namingTask;
    if (!task) return;
    if (task.key !== model.activeKey || task.worktreeId !== model.workspace.generatedWorktreeId) {
      namingTask = undefined;
      task.controller.abort();
      return;
    }
    if (!task.proposed || workspaceHasActivity() || model.workspaceBusy || model.workspaceDetailsBusy || model.gitBusy) return;
    namingTask = undefined;
    const now = branchPreferences();
    if (
      !now.autoRenameBranchFromWork ||
      now.branchPrefix !== task.settings.branchPrefix ||
      now.branchPrefixCustom !== task.settings.branchPrefixCustom ||
      now.branchNamePrompt !== task.settings.branchNamePrompt
    )
      return;
    const target = workspaceKey({ ...model.workspace, branch: task.proposed });
    if (model.entries[target]) return;
    model.workspaceBusy = true;
    workspaceRequest++;
    void AppService.renameGeneratedBranch(task.worktreeId, task.proposed)
      .then((raw) => {
        if (!raw.path || task.key !== model.activeKey || workspaceKey(raw) !== target) return;
        applyWorkspaceSelection(normalizeWorkspace(raw));
      })
      .catch((cause: unknown) => notifyToast(errorText(cause)))
      .finally(() => {
        model.workspaceBusy = false;
        commit();
      });
  }

  function commit() {
    if (model.pluginPage && !model.pluginPage.switching && model.pluginPage.scope.project !== model.workspace.path)
      leaveRailPages();
    if (draftOwner && drafts.hasPending()) {
      const wb = activeWorkbench();
      if (
        model.settingsOpen ||
        model.automationPage ||
        model.pluginPage ||
        findGroup(wb.root, wb.activeGroupId)?.activeTabId !== draftOwner
      ) {
        drafts.flush();
        draftOwner = undefined;
      }
    }
    releaseClosedNotebooks(findFileTab);
    maybeApplyBranchName();
    const wb = activeWorkbench();
    if (
      shellSnapshot &&
      (shellSnapshot.workspace.path !== model.workspace.path ||
        shellSnapshot.workspace.branch !== model.workspace.branch ||
        shellSnapshot.workspace.detached !== model.workspace.detached ||
        shellSnapshot.automationPage !== model.automationPage ||
        shellSnapshot.pluginPage !== model.pluginPage ||
        shellSnapshot.settingsOpen !== model.settingsOpen)
    ) {
      fileRouteRequest++;
      model.explorerRoute = null;
      model.conversationPreview = null;
      model.handoffRequest = null;
    }
    // A temporary width constraint should not discard the current folder.
    if (model.explorerRoute && !explorerVisible(model)) model.explorerRoute = null;
    if (
      model.explorerRoute?.kind === 'linked' &&
      model.explorerRoute.folder.chatId &&
      !findChatTabById(model.explorerRoute.folder.chatId)
    )
      model.explorerRoute = null;
    if (rootState(model.workspace.path, wb.root) === 'workspace') {
      if (
        wb.sleeping &&
        allGroups(wb.root).some((group) =>
          group.tabs.some((tab) => tab.kind === 'terminal' || (tab.kind === 'chat' && !sleepingChats.has(tab.session))),
        )
      )
        delete wb.sleeping;
      if (wb.rememberedEmpty && model.workspace.path) {
        rememberEmpty(model.activeKey, false);
        wb.rememberedEmpty = false;
      }
    }
    recordNavCurrent();
    model.revision += 1;
    const resized = fitSidebarSizes();
    shellSnapshot = shellCopy();
    if (resized) sidebarSizeListeners.forEach((listener) => listener());
    listeners.forEach((listener) => listener());
    const group = findGroup(wb.root, wb.activeGroupId);
    if (
      nativeSaveTimer === undefined &&
      (nativeCacheOwned ||
        group?.tabs.some(
          (tab) => tab.kind === 'chat' && (tab.session.hasChangeHistory || Object.keys(tab.session.agentSessions).length > 0),
        ))
    ) {
      nativeSaveTimer = window.setTimeout(saveNativeConversations, 200);
    }
  }

  function saveCurrentPreferences() {
    return savePreferences({
      voice: model.voice,
      theme: model.theme,
      themeMode: model.themeMode,
      themeStyle: model.themeStyle,
      transparencyEffects: model.transparencyEffects,
      sidebarWidth: model.sidebarWidth,
      rightSidebarWidth: model.rightSidebarWidth,
      leftSidebarView: model.leftSidebarView,
      rightSidebarTab: model.rightSidebarTab,
      tabOrder: model.tabOrder,
      previewTabs: model.previewTabs,
      confirmPinnedTabClose: model.confirmPinnedTabClose,
      confirmRunningClose: model.confirmRunningClose,
      showContinueInTerminalButton: model.showContinueInTerminalButton,
      defaultAgent: model.defaultAgent,
      agentPrefs: model.agentPrefs,
      chatFontSize: model.chatAppearance.fontSize,
      chatWidth: model.chatAppearance.width,
      quickCommands: model.quickCommands,
    });
  }

  function clearToast() {
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = undefined;
    toastUndo = undefined;
    model.toast = null;
  }

  function setToastInternal(text: string, undo?: { tabId?: string; run: () => void }) {
    clearToast();
    const id = newId();
    toastUndo = undo;
    model.toast = { id, text, canUndo: !!undo };
    toastTimer = window.setTimeout(
      () => {
        if (model.toast?.id === id) {
          clearToast();
          commit();
        }
      },
      undo ? FILE_RELOAD_UNDO_MS : 4000,
    );
  }

  function notifyToast(text: string, undo?: () => void) {
    setToastInternal(text, undo ? { run: undo } : undefined);
    commit();
  }

  function appendNotice(session: SessionState, notice: Omit<ComposerNotice, 'id'>) {
    const id = newId();
    session.notices = [...session.notices.filter((row) => row.text !== notice.text).slice(-2), { ...notice, id }];
    if (notice.kind === 'info') {
      window.setTimeout(() => {
        if (session.notices.some((row) => row.id === id)) {
          session.notices = session.notices.filter((row) => row.id !== id);
          commit();
        }
      }, 4000);
    }
  }

  function failSession(session: SessionState, text: string) {
    appendNotice(session, { kind: 'error', text });
    commit();
  }

  function notifyWorkspaceError(text: string) {
    const session = activeSessionAny();
    if (session) appendNotice(session, { kind: 'error', text });
    else setToastInternal(text);
  }

  function sendBlockFor(
    session: SessionState,
    workspace = sessionOwners.get(session)?.workspace ?? model.workspace,
    automatic = false,
  ) {
    return sendBlock({
      loadingHistory: session.loadingHistory,
      workspaceBusy: !automatic && model.workspaceBusy,
      catalogBusy: model.catalogBusy,
      workspace,
      available: model.available,
    });
  }

  function targetAgent(session: SessionState): AgentId {
    return session.pendingSwitch ?? session.activeAgent;
  }

  const agentSnapshots = new WeakMap<
    SessionState,
    {
      catalog: ModelCatalog;
      runtimeModels: SessionState['runtimeModels'];
      selections: SessionState['selections'];
      agents: Record<AgentId, AgentDef>;
    }
  >();
  function normalizedAgents(session: SessionState): Record<AgentId, AgentDef> {
    const old = agentSnapshots.get(session);
    if (
      old?.catalog === model.catalog &&
      old.runtimeModels === session.runtimeModels &&
      sameFields(old.selections, session.selections)
    )
      return old.agents;
    const agents = perAgent((id) => agentDefinition(id, session.runtimeModels[id] ?? model.catalog[id], session.selections[id]));
    agentSnapshots.set(session, {
      catalog: model.catalog,
      runtimeModels: session.runtimeModels,
      selections: { ...session.selections },
      agents,
    });
    return agents;
  }

  function normalizeSessionModels(session: SessionState) {
    if (session.isWorking) return;
    session.selections = perAgent((id) => {
      const models = session.runtimeModels[id] ?? model.catalog[id];
      if (!models.length && sessionModels(id)) return session.selections[id];
      return session.selections[id].model
        ? selectModel(models, session.selections[id])
        : newAgentSelection(model.agentPrefs, id, models);
    });
    syncSessionAgent(session);
  }

  function syncSessionAgent(session: SessionState) {
    // A running turn keeps its own provider and approvals. Queued messages
    // already carry their own target and permission snapshot.
    if (session.isWorking) return;
    const activeAgent = model.available.includes(session.activeAgent) ? session.activeAgent : defaultPreferredAgent();
    const pendingSwitch =
      session.pendingSwitch && session.pendingSwitch !== activeAgent && model.available.includes(session.pendingSwitch)
        ? session.pendingSwitch
        : null;
    if (targetAgent(session) !== (pendingSwitch ?? activeAgent)) session.usage = null;
    session.activeAgent = activeAgent;
    session.pendingSwitch = pendingSwitch;
  }

  function stopSession(tabId: string, session: SessionState) {
    streams.get(tabId)?.flush();
    streams.delete(tabId);
    session.approval = null;
    session.runningPermission = null;
    const timer = drainTimerByTab.get(tabId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      drainTimerByTab.delete(tabId);
    }
    const controller = turnByTab.get(tabId);
    if (controller) {
      turnByTab.delete(tabId);
      if (isRemote) void stopRemoteTurn(controller.signal).catch((e) => shellActions.notifyToast(errorText(e)));
      else if (session.mobileTaskId)
        void AppService.controlMobileChatTurn(session.mobileTaskId, 'stop', '').catch((e) =>
          shellActions.notifyToast(errorText(e)),
        );
      controller.abort();
      if (session.codexResume) void refreshSessionHistory(undefined, true);
    }
    delete session.mobileTaskId;
    if (session.isWorking) {
      session.isWorking = false;
      session.isStopping = false;
      session.messages = session.messages.map((message) => {
        if (!message.streaming) return message;
        const { streamingPhase: _phase, ...rest } = message;
        return {
          ...rest,
          streaming: false,
          stopped: true,
          workedSeconds: Math.max(1, Math.round((Date.now() - message.timestamp) / 1000)),
          ...(message.toolRun ? { toolRun: interruptRunningTools(message.toolRun) } : {}),
        };
      });
    } else if (session.isStopping) {
      session.isStopping = false;
    }
    if (!model.agentPrefs.overrides[targetAgent(session)].enabled) syncSessionAgent(session);
  }

  function syncAvailableAgents(refresh: boolean) {
    const enabled = (id: AgentId) => model.agentPrefs.overrides[id].enabled;
    model.available = AGENT_ORDER.filter(
      (id) =>
        enabled(id) && (model.catalog[id].length > 0 || model.agentAvailability.some((row) => row.agent === id && row.chat)),
    );
    const warnings = model.unavailable.filter(enabled);
    model.catalogWarning = warnings.length
      ? `无法读取 ${warnings.map((id) => AGENT_NAMES[id]).join('、')} 的模型，请检查登录状态或 CLI 版本。`
      : '';
    for (const entry of Object.values(model.entries)) {
      for (const group of allGroups(entry.workbench.root)) {
        for (const tab of group.tabs) {
          if (tab.kind !== 'chat') continue;
          const session = tab.session;
          if (refresh) normalizeSessionModels(session);
          else syncSessionAgent(session);
        }
      }
    }
  }

  async function checkAgentCLIs(updates = model.agentPrefs.checkUpdates) {
    if (!isMyGo() || model.cliUpdating) return;
    cliCheck?.abort();
    const controller = new AbortController();
    cliCheck = controller;
    model.cliChecking = true;
    model.cliError = '';
    commit();
    try {
      const rows = await AppService.checkAgentCLIs.with({ signal: controller.signal })(updates);
      if (controller.signal.aborted) return;
      model.cliRows = rows.filter((row) => AGENT_ORDER.some((id) => id === row.agent));
    } catch (error) {
      if (!controller.signal.aborted) model.cliError = errorText(error);
    } finally {
      if (!controller.signal.aborted) {
        model.cliChecking = false;
        commit();
      }
    }
  }

  async function updateCLI(agent: AgentId) {
    const row = model.cliRows.find((r) => r.agent === agent);
    if (isRemote || model.cliUpdating || !row?.updateAvailable || row.manual) return;
    model.cliUpdating = agent;
    if (row.problem) model.cliRows = model.cliRows.map((r) => (r.agent === agent ? { ...r, problem: '' } : r));
    cliCheck?.abort();
    model.cliChecking = false;
    commit();
    try {
      const next = await AppService.updateAgentCLI(agent, row.version, row.updateTarget);
      model.cliRows = model.cliRows.map((r) => (r.agent === agent ? next : r));
      if (next.version === row.version) {
        notifyToast(next.problem || `${AGENT_NAMES[agent]} 当前没有可用更新`);
      } else {
        notifyToast(`${AGENT_NAMES[agent]} 已更新至 ${next.version}`);
        void refreshModels();
      }
    } catch (error) {
      const problem = errorText(error);
      model.cliRows = model.cliRows.map((r) => (r.agent === agent ? { ...r, problem } : r));
      notifyToast(problem);
    } finally {
      model.cliUpdating = null;
      commit();
    }
  }

  async function refreshModels() {
    if (!isMyGo() || anyActivity()) return;
    load?.abort();
    const controller = new AbortController();
    load = controller;
    model.catalogBusy = true;
    model.catalogWarning = '';
    commit();
    try {
      const result = await AppService.catalog.with({ signal: controller.signal })();
      if (controller.signal.aborted) return;
      const grouped = perAgent((id) => (AGENT_ORDER.includes(id) ? result.models.filter((entry) => entry.agent === id) : []));
      model.catalog = grouped;
      model.agentAvailability = result.agents ?? [];
      model.unavailable = AGENT_ORDER.filter((id) => result.unavailable.includes(id));
      for (const entry of Object.values(model.entries)) {
        for (const group of allGroups(entry.workbench.root)) {
          for (const tab of group.tabs) {
            if (tab.kind !== 'chat' || tab.session.isWorking) continue;
            tab.session.runtimeModels = refreshRuntimeModels(tab.session.runtimeModels, grouped, model.unavailable);
          }
        }
      }
      syncAvailableAgents(true);
    } catch (e) {
      if (!controller.signal.aborted) {
        model.catalogWarning = `无法加载模型：${errorText(e)}`;
      }
    } finally {
      if (!controller.signal.aborted) {
        model.catalogBusy = false;
        commit();
      }
    }
  }

  function applyWorkspaceSelection(workspace: Workspace) {
    if (workspace.path !== model.workspace.path || workspace.branch !== model.workspace.branch) drafts.flush();
    const key = workspaceKey(workspace);
    if (key === model.activeKey) {
      activeEntry().workspace = workspace;
      model.workspace = workspace;
      acknowledgeGroupTransfer(workspace.path);
      return;
    }
    snapshots.flushAll();
    const previousEntry = activeEntry();
    // An automatic rename keeps the checkout and its running panes. Transfer
    // the entry and navigation history together, including in sibling windows.
    if (workspace.renamedFrom && !model.entries[key]) {
      const oldKey = workspaceKey({ ...workspace, branch: workspace.renamedFrom });
      const old = model.entries[oldKey];
      if (old?.workspace.generatedWorktreeId) {
        drafts.flush();
        savedDrafts.renameScope(oldKey, key);
        if (old.workbench.commitDraft) updateCommit(old.workbench, old.workbench.commitDraft, key);
        for (const group of allGroups(old.workbench.root)) {
          for (const tab of group.tabs) {
            if (tab.kind === 'file' && tab.editorScope) {
              tab.editorScope.workspace = fileScopeOf(workspace);
              snapshotFile(tab, true);
            }
            if (tab.kind !== 'chat') continue;
            const target = draftTargets.get(tab.session);
            if (target?.scope === oldKey) target.scope = key;
          }
        }
        for (const targets of queuedDrafts.values()) {
          for (const target of targets) if (target.scope === oldKey) target.scope = key;
        }
        model.entries[key] = old;
        delete model.entries[oldKey];
        for (const entry of navHistory) if ('workspaceKey' in entry && entry.workspaceKey === oldKey) entry.workspaceKey = key;
        if (oldKey === model.activeKey) {
          model.activeKey = key;
          old.workspace = workspace;
          model.workspace = workspace;
          return;
        }
      }
    }
    const existing = model.entries[key];
    if (existing) {
      existing.workspace = workspace;
    } else if (
      !initialPayload &&
      !previousEntry.workspace.path &&
      allGroups(previousEntry.workbench.root).some((group) =>
        group.tabs.some((tab) => tab.kind === 'chat' && tab.session.messages.length > 0),
      )
    ) {
      if (startupTransferPath !== workspace.path) recoverDrafts(workspace, previousEntry.workbench);
      // Move the restored tabs out of the startup placeholder. Each tab must
      // have one owner when a reply or a queued send looks it up by ID.
      delete model.entries[model.activeKey];
      previousEntry.workspace = workspace;
      model.entries[key] = previousEntry;
    } else {
      const source = activeChatSessionFor(previousEntry.workbench.activeGroupId, previousEntry.workbench);
      const restored = takeStartupWorkbench(workspace);
      const workbench = restored ?? newWorkbench(source, wasEmptied(key) && !source?.draft && !source?.attachments.length);
      const group = firstGroup(workbench.root);
      let destinationTab = restored ? undefined : group?.tabs.find((tab) => tab.kind === 'chat');
      if (
        restored &&
        group &&
        source &&
        !previousEntry.workspace.path &&
        (source.draft || source.attachments.length || source.replyTarget)
      ) {
        // Keep an unsent welcome-screen draft separate from restored threads.
        const tab = newChatTab(source);
        workbench.root = mapGroupNode(workbench.root, group.id, () => selectGroupTab(group, [...group.tabs, tab], tab.id));
        destinationTab = tab;
      }
      const destination = destinationTab?.kind === 'chat' ? destinationTab.session : null;
      if (destination) {
        if (source && !previousEntry.workspace.path) {
          destination.draft = source.draft;
          destination.pickedSkills = source.pickedSkills;
          source.pickedSkills = [];
          destination.attachments = source.attachments;
          destination.replyTarget = source.replyTarget;
          destination.draftVersion = source.draftVersion;
          source.draft = '';
          source.attachments = [];
          source.replyTarget = null;
          source.draftVersion += 1;
        }
        if (destination.draft && workspace.path) {
          const target = { id: newId(), scope: key, revision: '', agent: targetAgent(destination), source: '' };
          draftTargets.set(destination, target);
          savedDrafts.save(target, destination.draft);
        }
      }
      if (startupTransferPath !== workspace.path && !workbench.rememberedEmpty && !destination?.draft)
        recoverDrafts(workspace, workbench);
      model.entries[key] = { workspace, workbench };
    }
    model.activeKey = key;
    if (!existing) {
      applyStarterSurface(activeWorkbench(), workspace);
      separateRestoredChats(activeWorkbench());
    }
    if (!existing && workspace.path) loadCommit(activeWorkbench(), key);
    activeWorkbench().visited = Date.now();
    acknowledgeGroupTransfer(workspace.path);
    model.pinnedTabClose = null;
    model.dirtyFileClose = null;
    model.bulkTabClose = null;
    model.runningTabClose = null;
    model.workspace = workspace;
  }

  function stopWorkspaceDetails() {
    detailsLoad?.abort();
    detailsLoad = undefined;
    model.workspaceDetailsBusy = false;
  }

  function loadWorkspaceDetails(workspace: Workspace) {
    stopWorkspaceDetails();
    const controller = new AbortController();
    detailsLoad = controller;
    model.workspaceDetailsBusy = true;
    const key = workspaceKey(workspace);
    void AppService.workspaceDetails
      .with({ signal: controller.signal })(workspace.path, workspace.branch, workspace.detached)
      .then((raw) => {
        if (detailsLoad !== controller || model.activeKey !== key) return;
        const {
          recent,
          branches,
          branchVersion,
          indexVersion,
          files,
          changes,
          gitWarning,
          operation,
          isSparse,
          sparseDirectories,
        } = normalizeWorkspace(raw);
        const { operation: _previousOperation, indexVersion: _previousIndexVersion, ...selection } = model.workspace;
        lastDetails = { key, at: performance.now() };
        applyWorkspaceSelection({
          ...selection,
          ...(recent.length &&
          recent.length === selection.recent.length &&
          recent.every((p, i) => p.path === selection.recent[i]?.path)
            ? { recent }
            : {}),
          ...(operation ? { operation } : {}),
          ...(indexVersion ? { indexVersion } : {}),
          ...(branchVersion ? { branchVersion } : {}),
          branches,
          files,
          isSparse: !!isSparse,
          sparseDirectories: sparseDirectories ?? [],
          changes,
          lineStatsPending: !!raw.lineStatsPending,
          gitWarning: gitWarning || model.workspace.gitWarning,
        });
      })
      .catch((error: unknown) => {
        if (detailsLoad === controller && model.activeKey === key) notifyWorkspaceError(errorText(error));
      })
      .finally(() => {
        if (detailsLoad !== controller) return;
        detailsLoad = undefined;
        model.workspaceDetailsBusy = false;
        commit();
      });
  }

  function showWorkspaceSelection(raw: Workspace) {
    const workspace = normalizeWorkspace(raw);
    if (workspace.path === model.workspace.path && workspace.branches.length === 0) {
      // Checkout can change HEAD without changing refs. Keep the picker usable
      // with the same order while Git supplies any newly created/tracked refs.
      workspace.branches = model.workspace.branches;
    }
    applyWorkspaceSelection(workspace);
    loadWorkspaceDetails(workspace);
  }

  async function changeWorkspace(
    fetchWorkspace: () => Promise<Workspace | null | undefined>,
    full = false,
    onSelected?: () => void,
    reportFailure: (message: string) => void = notifyWorkspaceError,
  ): Promise<boolean> {
    if (!isMyGo() || model.workspaceBusy || model.gitBusy) return false;
    const request = ++workspaceRequest;
    model.workspaceBusy = true;
    commit();
    try {
      const raw = await fetchWorkspace();
      // An incomplete host reply must not consume the pending conversation
      // or replace the empty startup workspace with an invalid path.
      if (request !== workspaceRequest || typeof raw?.path !== 'string') return false;
      if (!raw.path) {
        if (full && !model.workspace.path) applyWorkspaceSelection(normalizeWorkspace(raw));
        return false;
      }
      if (full && hydrated) {
        stopWorkspaceDetails();
        applyWorkspaceSelection(normalizeWorkspace(raw));
      } else {
        showWorkspaceSelection(raw);
      }
      onSelected?.();
      if (isRemote) void restoreRemoteTasks();
      return true;
    } catch (e) {
      if (request === workspaceRequest) reportFailure(errorText(e));
      return false;
    } finally {
      if (request === workspaceRequest) {
        if (full) hydrated = true;
        model.workspaceBusy = false;
        commit();
      }
    }
  }

  function firstGroup(node: WorkbenchNode): WorkbenchGroup | null {
    return node.kind === 'group' ? node.group : firstGroup(node.first);
  }

  let remoteRevision = 0;
  const restoredTasks = new Set<string>();
  let readingMobileContinuations = false;
  let mobileContinuationsActive = false;
  const receivedMobileContinuations = new Set<string>();
  async function restoreMobileContinuations() {
    if (!mobileContinuationsActive || isRemote || !isMyGo() || document.hidden || readingMobileContinuations) return;
    readingMobileContinuations = true;
    try {
      const tasks = await AppService.mobileChatContinuations([...receivedMobileContinuations]);
      if (!mobileContinuationsActive) return;
      for (const task of tasks) {
        const owner = findChatTabById(task.tabId);
        const agent = AGENT_ORDER.find((value) => value === task.agent);
        if (!owner || !agent || owner.entry.workspace.path !== task.workspace || owner.entry.workspace.branch !== task.branch)
          continue;
        const { session, group } = owner;
        if (session.isWorking || session.loadingHistory || session.messages.at(-1)?.id !== task.previousMessageId) continue;
        receivedMobileContinuations.add(task.id);
        if (receivedMobileContinuations.size > 64)
          receivedMobileContinuations.delete(receivedMobileContinuations.values().next().value!);
        session.agentSessions = {};
        if (task.resume) {
          session.codexResume = task.resume;
          session.sourceSessionId = 'codex:' + task.resume.threadId;
        }
        session.selections[agent] = { ...session.selections[agent], model: task.model };
        const item: QueuedMessage = {
          id: 'mobile-user-' + task.id,
          markdown: task.prompt,
          images: [],
          timestamp: task.startedAt,
          targetAgent: agent,
          settings: {
            model: task.model,
            effort: task.effort,
            fast: false,
            permissionMode: chatPermissionMode(agent, task.permissionMode),
            plan: !!task.plan,
          },
        };
        void deliverFor({ groupId: group.id, tabId: task.tabId, session }, item, session.queue, { restored: task });
      }
    } catch {
      // A read is retried on the next foreground tick. Never resend the prompt.
    } finally {
      readingMobileContinuations = false;
    }
  }
  async function restoreRemoteTasks(requested?: string): Promise<boolean> {
    if (!isRemote || !model.workspace.path) return false;
    const key = model.activeKey;
    const revision = ++remoteRevision;
    try {
      const tasks = await RemoteService.tasks();
      if (revision !== remoteRevision || key !== model.activeKey) return false;
      for (const task of tasks) {
        if (
          task.workspace !== model.workspace.path ||
          (requested
            ? task.id !== requested || task.kind !== 'chat' || !task.done || !task.failure
            : restoredTasks.has(task.id) || !needsSubscription(task.id, task.done))
        )
          continue;
        const agent = AGENT_ORDER.find((a) => a === task.agent);
        if (task.kind === 'terminal') {
          const exists = Object.values(model.entries).some((entry) =>
            allGroups(entry.workbench.root).some((g) => g.tabs.some((t) => t.kind === 'terminal' && t.pane.ptyId === task.id)),
          );
          if (!exists)
            shellActions.openTerminalTab({
              attachedPty: task.id,
              workspacePath: task.workspace,
              title: agent ? AGENT_NAMES[agent] + ' · 远程终端' : '远程终端',
              agent: agent ?? null,
            });
          restoredTasks.add(task.id);
          continue;
        }
        if (task.kind !== 'chat' || !agent) continue;
        const groupId = activeWorkbench().activeGroupId;
        const tab = createTabFor(groupId, agent);
        if (!tab) continue;
        restoredTasks.add(task.id);
        const session = tab.session;
        session.remoteTaskId = task.id;
        if (task.resume) {
          session.codexResume = task.resume;
          session.sourceSessionId = 'codex:' + task.resume.threadId;
        }
        if (task.model) session.selections[agent] = { ...session.selections[agent], model: task.model };
        session.permissions[agent] = chatPermissionMode(agent, task.permissionMode);
        if (task.plan) session.interactionMode = 'plan';
        const item: QueuedMessage = {
          id: newId(),
          markdown: task.prompt,
          images: [],
          timestamp: task.startedAt,
          targetAgent: agent,
          settings: { model: task.model, effort: '', fast: false, permissionMode: session.permissions[agent], plan: !!task.plan },
        };
        void deliverFor({ groupId: activeWorkbench().activeGroupId, tabId: tab.id, session }, item, session.queue, {
          restored: task,
        });
        if (requested) return true;
      }
    } catch (e) {
      if (requested) throw e;
      if (revision === remoteRevision) notifyToast('无法恢复远程任务 · ' + errorText(e));
    }
    return false;
  }
  const refreshWorkspace = async () => {
    lastDetails = undefined;
    await changeWorkspace(() => (hydrated ? AppService.workspace('') : readInitialWorkspace()), true);
  };
  const chooseProject = async (selected?: (path: string) => void) => {
    await changeWorkspace(
      () => AppService.chooseProject(),
      false,
      () => selected?.(model.workspace.path),
    );
  };
  const openProject = (path: string, onSelected?: () => void) => {
    if (path !== model.workspace.path) return changeWorkspace(() => AppService.selectWorkspace(path), false, onSelected);
    onSelected?.();
    return Promise.resolve(true);
  };
  const switchBranch = async (name: string, kind: 'local' | 'remote' | 'create') => {
    if (workspaceHasActivity()) return;
    if (
      allGroups(activeWorkbench().root).some((g) =>
        g.tabs.some((t) => t.kind === 'file' && (t.saving || t.moving || t.reloading || isDirtyFileTab(t) || notebookBusy(t))),
      )
    ) {
      notifyToast('请先保存或放弃当前文件的编辑，并等待笔记本和文件操作结束后再切换分支');
      return;
    }
    await changeWorkspace(() => AppService.switchBranch(model.workspace.path, model.workspace.branch, name, kind));
  };

  async function refreshFocusedWorkspace() {
    if (document.hidden || (lastDetails?.key === model.activeKey && performance.now() - lastDetails.at < 3000)) return;
    if (
      !isMyGo() ||
      model.workspaceBusy ||
      model.workspaceDetailsBusy ||
      model.gitBusy ||
      !model.workspace.path ||
      workspaceHasActivity()
    )
      return;
    const request = ++workspaceRequest;
    const key = model.activeKey;
    try {
      const raw = await AppService.selectWorkspace('');
      if (request !== workspaceRequest || key !== model.activeKey || model.gitBusy || workspaceHasActivity() || !raw.path) return;
      if (workspaceKey(raw) === key) {
        // A focus refresh should not replace a visible file tree with a blank one.
        const workspace = {
          ...model.workspace,
          ...normalizeWorkspace(raw),
          files: model.workspace.files,
          changes: model.workspace.changes,
        };
        applyWorkspaceSelection(workspace);
        loadWorkspaceDetails(workspace);
      } else {
        showWorkspaceSelection(raw);
      }
      commit();
    } catch {
      // Explicit refresh reports errors; window focus may change in a native dialog.
    }
  }

  function resolveModelLabelFor(targetAgentId: AgentId, modelId: string, selection?: AgentSelection): string {
    const def = agentDefinition(targetAgentId, model.catalog[targetAgentId], selection ?? { model: modelId });
    const match = def.models.find((m) => m.value === modelId);
    return match?.label || modelId || AGENT_NAMES[targetAgentId];
  }

  function recordHarnessSwitchInSession(
    session: SessionState,
    fromAgent: AgentId,
    fromModel: string,
    toAgent: AgentId,
    toModel: string,
  ) {
    const hasRealMessages = session.messages.some((m) => m.kind !== 'harness-switch');
    if (!hasRealMessages) return;
    if (fromAgent === toAgent && fromModel === toModel) return;
    const fromModelLabel = resolveModelLabelFor(fromAgent, fromModel, session.selections[fromAgent]);
    const toModelLabel = resolveModelLabelFor(toAgent, toModel, session.selections[toAgent]);
    const last = session.messages.at(-1);
    if (last?.kind === 'harness-switch' && last.harnessSwitch) {
      if (last.harnessSwitch.fromAgent === toAgent && (last.harnessSwitch.fromModel ?? '') === toModel) {
        session.messages = session.messages.slice(0, -1);
        return;
      }
      session.messages = [
        ...session.messages.slice(0, -1),
        {
          ...last,
          timestamp: Date.now(),
          harnessSwitch: {
            ...last.harnessSwitch,
            toAgent,
            ...(toModel ? { toModel } : {}),
            toModelLabel,
          },
        },
      ];
      return;
    }
    session.messages = [
      ...session.messages,
      {
        id: newId(),
        role: 'assistant',
        kind: 'harness-switch',
        markdown: '',
        timestamp: Date.now(),
        harnessSwitch: {
          fromAgent,
          ...(fromModel ? { fromModel } : {}),
          fromModelLabel,
          toAgent,
          ...(toModel ? { toModel } : {}),
          toModelLabel,
          via: 'composer',
        },
      },
    ];
  }

  function setOptionFor(groupId: string, id: string, value: string | boolean, requestedAgent?: AgentId) {
    const context = resolveSession(groupId);
    if (!context) return;
    const session = context.session;
    starterSessions.delete(session);
    const agent = requestedAgent ?? targetAgent(session);
    const definition = agentDefinition(agent, session.runtimeModels[agent] ?? model.catalog[agent], session.selections[agent]);
    if (id === 'permissionMode') {
      const mode = definition.permissionModes.find((option) => option === value);
      if (mode && session.interactionMode !== 'plan' && agent === targetAgent(session)) {
        session.permissions = { ...session.permissions, [agent]: mode };
        commit();
      }
      return;
    }
    if (id === 'interactionMode') {
      session.interactionMode = value === 'plan' ? 'plan' : 'default';
      commit();
      return;
    }
    const previous = session.selections[agent];
    let selection: AgentSelection;
    if (id === 'model' && definition.models.some((entry) => entry.value === value)) {
      selection = selectModel(definition.models, { ...previous, model: String(value) });
      if (selection.model !== previous.model) {
        session.usage = null;
        if (agent === targetAgent(session)) {
          recordHarnessSwitchInSession(session, agent, previous.model, agent, selection.model);
        }
      }
    } else if (id === 'effort' && definition.efforts.some((row) => row.value === value)) {
      selection = { ...previous, effort: String(value) };
    } else if (id === 'fastMode' && definition.supportsFastMode) {
      selection = { ...previous, fastMode: !!value };
    } else {
      return;
    }
    session.selections = { ...session.selections, [agent]: selection };
    if (session.loadingHistory) changedDuringReplay.add(session);
    commit();
  }

  function switchToFor(groupId: string, agent: AgentId) {
    const context = resolveSession(groupId);
    if (!context || !model.available.includes(agent)) return;
    starterSessions.delete(context.session);
    const prevAgent = targetAgent(context.session);
    const prevModel = context.session.selections[prevAgent]?.model ?? '';
    const nextPending = agent === context.session.activeAgent ? null : agent;
    if (nextPending !== context.session.pendingSwitch) {
      if (context.session.loadingHistory) changedDuringReplay.add(context.session);
      context.session.pendingSwitch = nextPending;
      // Keep the chat's read-only plan even if the next agent has no /plan command.
      if (nextPending !== null) {
        context.session.usage = null;
      }
      const nextModel = context.session.selections[agent]?.model ?? '';
      recordHarnessSwitchInSession(context.session, prevAgent, prevModel, agent, nextModel);
    }
    commit();
  }

  function clearConversationFor(groupId: string, startNew = false) {
    const context = resolveSession(groupId);
    if (!context) return;
    const session = context.session;
    stopSession(context.tabId, session);
    session.draftVersion += 1;
    saveWorkspaceDraft(session, '');
    draftTargets.delete(session);
    session.queue.forEach(forgetQueuedDraft);
    // /clear only clears context. /new reuses the tab with fresh permissions.
    if (startNew) session.permissions = newChatPermissions();
    Object.assign(session, emptyConversation(), {
      interactionMode: startNew ? 'default' : session.interactionMode,
      sourceSessionId: null,
      queue: [],
      notices: [],
      editingQueueId: null,
      pickerRequest: null,
      isWorking: false,
      isStopping: false,
    });
    commit();
  }

  function compactConversationFor(groupId: string) {
    const context = resolveSession(groupId);
    if (!context) return;
    const session = context.session;
    if (session.isWorking || session.isStopping) return;
    session.codexResume = null;
    session.agentSessions = {};
    session.runtimeModels = {};
    session.sourceSessionId = null;
    session.historyStart = Math.max(0, session.messages.length - 4);
    session.usage = null;
    session.draft = '';
    saveWorkspaceDraft(session, '');
    appendNotice(session, { kind: 'info', text: '下次发送仅附带最近 4 条历史消息。' });
    commit();
  }

  function requestPickerFor(groupId: string, id: string) {
    const context = resolveSession(groupId);
    if (!context) return;
    context.session.pickerRequest = { id, nonce: Date.now() };
    commit();
  }

  function openMcpTrayFor(groupId: string) {
    const context = resolveSession(groupId);
    if (!context) return;
    context.session.mcpTrayOpen = true;
    context.session.mcpTrayOpens += 1;
    commit();
  }

  function closeMcpTrayFor(groupId: string) {
    const context = resolveSession(groupId);
    if (!context || !context.session.mcpTrayOpen) return;
    context.session.mcpTrayOpen = false;
    commit();
  }

  function orchestrationSeed(context: SessionContext | null, goal?: string): WorkerSeed {
    const session = context?.session;
    const current = session ? targetAgent(session) : model.defaultAgent;
    const agent = workerAgents.includes(current) ? current : (model.available.find((id) => workerAgents.includes(id)) ?? 'pi');
    return {
      goal: goal ?? '',
      create: goal !== undefined,
      path: model.workspace.path,
      agent,
      selection: session?.selections[agent] ?? selectModel(model.catalog[agent]),
      context: session ? workerContext(session.messages.slice(session.historyStart)) : '',
      ...(agent === 'codex' && session?.codexResume ? { sourceThread: session.codexResume } : {}),
      sourceTab: context?.tabId ?? '',
      originalDraft: goal === undefined ? '' : (session?.draft ?? ''),
    };
  }
  // The command, clarifications and revisions all enter the normal chat
  // transcript. Only an explicit user gesture can reach startOrchestration.
  function beginDiscussion(context: SessionContext, markdown: string, message: string) {
    const { session } = context;
    if (session.isWorking || session.isStopping || session.queue.length || session.planning?.starting)
      return failSession(session, '请等待当前对话和队列处理完成');
    if (session.attachments.length || session.replyTarget || session.pickedSkills.length)
      return failSession(session, '编排规划只接收文字，请先移除附件、引用或其他技能。');
    const reason = sendBlockFor(session);
    if (reason) return failSession(session, reason);
    const agent = targetAgent(session);
    if (!workerAgents.includes(agent)) return failSession(session, '请先切换到 Pi、Claude、Codex 或 Antigravity');
    const { path, branch } = model.workspace;
    const seed = orchestrationSeed(context, message);
    const fresh = newOrchestration(seed, path);
    const previous = session.planning;
    const reuse =
      previous?.draft.workspacePath === path && previous.branch === branch && previous.draft.coordinator.agent === agent;
    const config = reuse ? { ...previous.draft, coordinator: fresh.coordinator } : fresh;
    if (agent === 'codex' && session.codexResume) config.sourceThread = session.codexResume;
    const choice = session.selections[agent];
    const item: QueuedMessage = {
      id: newId(),
      markdown: markdown.trim(),
      images: [],
      timestamp: Date.now(),
      targetAgent: agent,
      settings: { model: choice.model, effort: choice.effort ?? '', fast: choice.fastMode ?? false, plan: true },
    };
    session.coordinatorTarget = undefined;
    void deliverFor(context, item, session.queue, {
      consumeDraft: true,
      discussion: { config, message, branch, history: reuse ? workerContext(session.messages.slice(session.historyStart)) : '' },
    });
  }

  function decidePlan(context: SessionContext, id: string, action: 'edit' | 'cancel' | 'start', typed = '') {
    const { session, tabId } = context;
    const plan = session.planning;
    if (!plan || plan.draft.sourceMessage !== id || plan.starting || session.isWorking || session.isStopping) return;
    if (action === 'cancel') {
      session.planning = undefined;
      if (typed) {
        session.draft = '';
        session.draftVersion++;
        saveWorkspaceDraft(session, '');
      }
      commit();
      return;
    }
    const c = plan.draft;
    if (c.workspacePath !== model.workspace.path || plan.branch !== model.workspace.branch || model.workspaceBusy)
      return failSession(session, '工作区已更改，请重新规划');
    if (action === 'edit') {
      model.orchestration = { ...orchestrationSeed(context), create: true, initial: c };
      commit();
      return;
    }
    if (!plan.ready) return failSession(session, '请先提供具体目标，生成计划后再确认');
    const issue = planIssue(plan, model.catalog);
    if (issue) return failSession(session, issue);
    const starting = { ...plan, starting: true };
    const version = session.draftVersion;
    session.planning = starting;
    commit();
    void AppService.startOrchestration(safeWorkerOptions(c))
      .then((run) => {
        if (findChatTabById(tabId)?.session !== session) return;
        if (typed && session.draftVersion === version && session.draft === typed) {
          session.draft = '';
          session.draftVersion++;
          saveWorkspaceDraft(session, '');
        }
        if (!run.completedAt && session.planning === starting)
          session.coordinatorTarget = { id: run.id, continueCompleted: false };
        shellActions.publishWorkerReport(run);
        commit();
      })
      .catch((err) => {
        if (findChatTabById(tabId)?.session !== session || session.planning !== starting) return;
        session.planning = plan;
        failSession(session, errorText(err));
      });
  }

  function runSlashFor(groupId: string, name: string, argument = ''): boolean {
    const context = resolveSession(groupId);
    if (!context) return false;
    const { session } = context;
    const agent = targetAgent(session);
    const normalized = name.toLowerCase();
    if (!sessionCommands(agent).some((command) => command.host && command.name === normalized)) {
      return runPluginSlash(
        agent,
        sessionOwners.get(session)?.workspace.path ?? model.workspace.path,
        groupId,
        normalized,
        argument,
        session.runtimeCommands,
      );
    }
    const error = (text: string) => {
      failSession(session, text);
      return true;
    };
    const arg = argument.trim();
    let rest = '';
    switch (normalized) {
      case 'orchestration':
        beginDiscussion(context, '/orchestration ' + arg, arg);
        return true;
      case 'resume':
        session.resumeQuery = arg.replace(/\s+/g, ' ');
        void refreshSessionHistory();
        break;
      case 'mcp':
        rest = argument.trimStart();
        openMcpTrayFor(groupId);
        break;
      case 'fork': {
        if (arg) return error('请单独发送 /fork，然后在新聊天中输入内容');
        const last = session.messages
          .slice()
          .reverse()
          .find(
            (row) => row.role === 'assistant' && row.kind !== 'harness-switch' && !row.failed && !row.stopped && !row.streaming,
          );
        if (session.isWorking || session.isStopping || !last) return error('请等到有完整回复后再创建分支');
        session.draft = '';
        session.pickedSkills = [];
        session.draftVersion++;
        saveWorkspaceDraft(session, '');
        forkFromMessageFor(groupId, last.id);
        return true;
      }
      case 'plan':
      case 'default':
        rest = argument.trimStart();
        setOptionFor(groupId, 'interactionMode', normalized);
        break;
      case 'clear':
      case 'new':
      case 'compact':
        if (session.isWorking || session.isStopping || session.queue.length) return error('请等待当前对话和队列处理完成');
        if (session.attachments.length || session.replyTarget) return error('请单独发送此命令，不要附带文件或引用');
        if (arg) {
          if (normalized === 'compact' && (agent === 'pi' || agent === 'claude')) return false;
          return error('/' + normalized + ' 不接受参数');
        }
        if (normalized === 'compact') compactConversationFor(groupId);
        else clearConversationFor(groupId, normalized === 'new');
        break;
      case 'model':
      case 'effort': {
        if (!arg) {
          requestPickerFor(groupId, 'model');
          break;
        }
        const definition = agentDefinition(
          agent,
          session.runtimeModels[agent] ?? model.catalog[agent],
          session.selections[agent],
        );
        const choices = normalized === 'model' ? definition.models : definition.efforts;
        const value = arg.toLowerCase();
        const label = agent === 'claude' ? value.replace(/^claude\s+/, '') : value;
        const choice = choices.find(
          (entry) =>
            entry.value.toLowerCase() === value || entry.label.toLowerCase() === value || entry.label.toLowerCase() === label,
        );
        if (!choice) return error((normalized === 'model' ? '无法选择模型 ' : '无法选择推理强度 ') + arg);
        setOptionFor(groupId, normalized, choice.value, agent);
        break;
      }
      default:
        return false;
    }
    session.pickedSkills = rest ? retainedPicks(rest, session.pickedSkills, -session.draft.lastIndexOf(rest)) : [];
    session.draft = rest;
    session.draftVersion++;
    saveWorkspaceDraft(session, rest);
    commit();
    return true;
  }

  async function sendReviewNotes(path: string, target: ReviewTarget, prompt: string) {
    if (
      model.workspace.path !== path ||
      model.workspaceBusy ||
      model.catalogBusy ||
      !model.available.includes(target.agent) ||
      !prompt.trim()
    )
      return false;
    const group = findGroup(activeWorkbench().root, target.groupId);
    if (!group) return false;
    const tab = target.tabId ? group.tabs.find((row) => row.id === target.tabId) : createTabFor(group.id, target.agent);
    if (
      tab?.kind !== 'chat' ||
      tab.session.loadingHistory ||
      tab.session.isWorking ||
      tab.session.isStopping ||
      tab.session.queue.length ||
      turnByTab.has(tab.id) ||
      targetAgent(tab.session) !== target.agent
    )
      return false;
    if (target.tabId) activateTabFor(group.id, tab.id);
    return (
      (await submitFor(
        { groupId: activeWorkbench().activeGroupId, tabId: tab.id, session: tab.session },
        prompt,
        false,
        false,
        true,
      )) === true
    );
  }

  const directing = new WeakSet<SessionState>();
  async function directCoordinator(
    { tabId, session }: SessionContext,
    target: NonNullable<Conversation['coordinatorTarget']>,
    markdown: string,
  ) {
    if (directing.has(session)) return;
    if (
      session.attachments.length ||
      session.replyTarget ||
      session.pickedSkills.length ||
      markdown.trimStart().startsWith('/')
    ) {
      failSession(session, '协调指令只接收文字。发送附件、引用或技能前，请切回普通聊天。');
      return;
    }
    const version = session.draftVersion;
    directing.add(session);
    try {
      const receipt = await AppService.guideOrchestration(
        target.id,
        tabId,
        crypto.randomUUID(),
        markdown,
        target.continueCompleted,
      );
      if (findChatTabById(tabId)?.session !== session) return;
      if (session.coordinatorTarget === target && target.continueCompleted)
        session.coordinatorTarget = { id: target.id, continueCompleted: false };
      if (session.draftVersion === version && session.draft === markdown) {
        session.draft = '';
        session.draftVersion++;
        saveWorkspaceDraft(session, '');
      }
      const id = 'orchestration:' + target.id + ':' + receipt.id;
      if (!session.messages.some((m) => m.id === id))
        session.messages = [...session.messages, { id, role: 'user', markdown: receipt.body, timestamp: receipt.createdAt }];
      session.revealLatestVersion++;
      commit();
    } catch (err) {
      if (findChatTabById(tabId)?.session === session) failSession(session, errorText(err));
    } finally {
      directing.delete(session);
    }
  }

  function submitFor(context: SessionContext, markdown: string, interrupt: boolean, fromDraft: boolean, reviewNotes = false) {
    const { session, tabId } = context;
    const images = fromDraft ? session.attachments : [];
    if (!markdown.trim() && !images.length) return;
    const agent = targetAgent(session);
    if (fromDraft) {
      const invocation = orchestrationInvocation(markdown, agent);
      if (invocation) return beginDiscussion(context, markdown, invocation.message);
      const command = draftSlashCommand(markdown, agent, session.pickedSkills, interrupt);
      if (command && runSlashFor(context.groupId, command.name, command.argument)) return;
      if (session.planning) {
        const text = markdown.trim();
        const id = session.planning.draft.sourceMessage!;
        if (!images.length && !session.replyTarget && !session.pickedSkills.length) {
          if (/^(?:取消编排|退出编排|取消计划|取消|切回普通聊天)[。！!]?$/u.test(text))
            return decidePlan(context, id, 'cancel', markdown);
          if (/^(?:确认执行|确认并开始编排|确认计划|确认|开始执行)[。！!]?$/u.test(text))
            return decidePlan(context, id, 'start', markdown);
        }
        return beginDiscussion(context, markdown, text);
      }
    }
    if (fromDraft && session.coordinatorTarget) {
      void directCoordinator(context, session.coordinatorTarget, markdown);
      return;
    }
    const reason = sendBlockFor(session);
    if (reason) {
      failSession(session, reason);
      return;
    }
    const choice = session.selections[agent];
    const permissionMode = chatPermissionMode(agent, session.permissions[agent]);
    const reply = fromDraft ? session.replyTarget : null;
    if (
      images.some((file) => file.kind === 'image') &&
      (session.runtimeModels[agent] ?? model.catalog[agent]).find((entry) => entry.value === choice.model)?.textOnly
    ) {
      failSession(session, '当前模型不支持图片，请移除图片或切换模型');
      return;
    }
    // Keep all picks in the editable draft. Only the receiving agent gets its own skill references.
    const pickedSkills = fromDraft
      ? retainedPicks(markdown.trim(), session.pickedSkills, markdown.trimStart().length - markdown.length).filter(
          (skill) => skill.agent === agent,
        )
      : [];
    const item: QueuedMessage = {
      ...(pickedSkills.length ? { pickedSkills } : {}),
      id: newId(),
      markdown: markdown.trim(),
      images,
      timestamp: Date.now(),
      targetAgent: agent,
      settings: {
        model: choice.model,
        effort: choice.effort ?? '',
        fast: choice.fastMode ?? false,
        ...(session.interactionMode !== 'plan' && AGENT_PERMISSION_MODES[agent].includes(permissionMode)
          ? { permissionMode }
          : {}),
        plan: session.interactionMode === 'plan',
      },
      ...(reply
        ? {
            replyQuote: {
              messageId: reply.messageId,
              author: reply.author,
              excerpt: reply.excerpt,
              label: reply.author === 'agent' ? (reply.agentLabel ?? AGENT_NAMES[agent]) : null,
            },
          }
        : {}),
    };
    const busy = turnByTab.has(tabId) || drainTimerByTab.has(tabId);
    if (busy && (!interrupt || session.pendingSwitch)) {
      if (fromDraft) {
        holdDraft(session, item);
        session.draftVersion += 1;
      }
      session.queue = [...session.queue, item];
      if (fromDraft) {
        session.draft = '';
        session.pickedSkills = [];
        session.attachments = [];
        session.replyTarget = null;
      }
      commit();
      return;
    }
    return deliverFor(context, item, session.queue, { consumeDraft: fromDraft, reviewNotes });
  }

  function noteReply(context: SessionContext, failed: boolean) {
    const { session, tabId } = context;
    const owner = findChatTabById(tabId);
    if (owner?.session !== session) return;
    const { entry, group } = owner;
    const { workspace } = entry;
    const inFront = !document.hidden && document.hasFocus();
    if (
      inFront &&
      entry === activeEntry() &&
      !model.settingsOpen &&
      !model.automationPage &&
      !model.pluginPage &&
      group.activeTabId === tabId &&
      visiblePanes(grid).some((cell) => cell.id === group.id) &&
      (!expandedGroupId || expandedGroupId === group.id)
    )
      return;
    session.hasUnreadReply = true;
    // The sidebar owns visibility and mute preferences. Both leave unread intact.
    if (!inFront)
      window.dispatchEvent(new CustomEvent('work:workspace-turn', { detail: { path: workspace.path, tabId, failed } }));
  }

  function drainQueueFor(context: SessionContext, trigger: 'automatic' | 'manual') {
    const { session, tabId } = context;
    const head = session.queue[0];
    if (!head || head.failure || turnByTab.has(tabId) || session.isWorking || session.editingQueueId) return;
    void deliverFor(
      context,
      head,
      session.queue.filter((row) => row.id !== head.id),
      { automatic: trigger === 'automatic' },
    );
  }

  async function deliverFor(
    context: SessionContext,
    item: QueuedMessage,
    remaining: QueuedMessage[],
    {
      consumeDraft,
      automatic,
      reviewNotes,
      restored,
      discussion,
    }: {
      consumeDraft?: boolean;
      automatic?: boolean;
      reviewNotes?: boolean;
      restored?: RemoteTask & { messageId?: string };
      discussion?: OrchestrationDiscussion;
    } = {},
  ) {
    const { session, tabId } = context;
    // A scheduled send can fire while a different project is loading. Only
    // the tab that owns the queue can supply its directory and branch.
    const owner = findChatTabById(tabId);
    if (owner?.session !== session) return false;
    const { workspace } = owner.entry;
    const reason = !restored && sendBlockFor(session, workspace, automatic);
    if (reason) {
      failSession(session, reason);
      return false;
    }
    if (!restored && turnSkills(item.markdown, item.pickedSkills ?? []).length > 16) {
      failSession(session, '每条消息最多引用 16 个技能');
      return false;
    }
    stopSession(tabId, session);
    if (restored && !isRemote) session.mobileTaskId = restored.id;
    const controller = new AbortController();
    turnByTab.set(tabId, controller);
    const agent = item.targetAgent;
    const resolveModelLabel = (targetAgent: AgentId, modelId: string): string => {
      const def = agentDefinition(targetAgent, model.catalog[targetAgent], session.selections[targetAgent]);
      const match = def.models.find((m) => m.value === modelId);
      return match?.label || modelId || AGENT_NAMES[targetAgent];
    };
    const nextModelId = item.settings.model || session.selections[agent]?.model || '';
    const nextModelLabel = resolveModelLabel(agent, nextModelId);
    const previousAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant' && m.kind !== 'harness-switch');
    const prevAgent = previousAssistant?.agent;
    // A return to another harness needs the intervening visible conversation too.
    if (prevAgent && prevAgent !== agent) session.agentSessions = {};
    const prevModelId = previousAssistant?.model ?? '';
    const prevModelLabel = previousAssistant?.modelLabel || (prevAgent ? resolveModelLabel(prevAgent, prevModelId) : '');
    const trailingSwitch = session.messages.at(-1)?.kind === 'harness-switch';
    const switched =
      !trailingSwitch &&
      Boolean(previousAssistant) &&
      ((prevAgent && prevAgent !== agent) || (Boolean(prevModelId) && Boolean(nextModelId) && prevModelId !== nextModelId));
    const resume = agent === 'codex' ? session.codexResume : null;
    // A phone joining a local turn still needs the visible conversation even
    // when the native thread already owns the model's context.
    const history =
      resume && isRemote ? [] : session.messages.slice(session.historyStart).filter((m) => m.kind !== 'harness-switch');
    let checkedName = false;
    const startNaming = (initialReply = '') => {
      if (discussion || restored || checkedName || resume || history.length || reviewNotes) return;
      checkedName = true;
      if (owner.entry === activeEntry()) suggestBranch(item.markdown, initialReply);
    };
    const start = restored?.startedAt ?? Date.now();
    const switchEvent: ChatMessage | null =
      switched && prevAgent
        ? {
            id: newId(),
            role: 'assistant',
            kind: 'harness-switch',
            markdown: '',
            timestamp: start,
            harnessSwitch: {
              fromAgent: prevAgent,
              ...(prevModelId ? { fromModel: prevModelId } : {}),
              fromModelLabel: prevModelLabel || AGENT_NAMES[prevAgent],
              toAgent: agent,
              ...(nextModelId ? { toModel: nextModelId } : {}),
              toModelLabel: nextModelLabel,
              via: 'composer',
            } satisfies HarnessSwitchInfo,
          }
        : null;
    const changeTurn = ++session.changeTurn;
    const user: ChatMessage = {
      changeTurn,
      id: newId(),
      role: 'user',
      timestamp: start,
      markdown: item.markdown,
      ...(item.pickedSkills ? { pickedSkills: item.pickedSkills } : {}),
      images: item.images,
      ...(item.replyQuote ? { replyQuote: item.replyQuote } : {}),
    };
    const assistant: ChatMessage = {
      changeTurn,
      id: restored?.messageId ?? (discussion ? 'orchestration-plan:' + newId() : newId()),
      role: 'assistant',
      agent,
      ...(nextModelId ? { model: nextModelId } : {}),
      modelLabel: nextModelLabel,
      markdown: '',
      timestamp: start,
      streaming: true,
      streamingPhase: 'connecting',
    };
    const wasQueued = remaining !== session.queue;
    const retryItems = wasQueued ? session.queue.filter((row) => !remaining.includes(row)) : [item];
    const originalReply = session.replyTarget;
    const previousActiveAgent = session.activeAgent;
    const previousPendingSwitch = session.pendingSwitch;
    const previousUsage = session.usage;
    if (consumeDraft) {
      holdDraft(session, item);
      session.draftVersion += 1;
    }
    let confirmed = false;
    const confirmDraft = () => {
      if (confirmed) return;
      confirmed = true;
      retryItems.forEach(forgetQueuedDraft);
    };
    session.activeAgent = agent;
    if (session.pendingSwitch === agent) session.pendingSwitch = null;
    session.queue = remaining;
    if (session.editingQueueId === item.id) session.editingQueueId = null;
    session.messages = [...session.messages, ...(switchEvent ? [switchEvent] : []), user, assistant];
    if (!automatic) session.revealLatestVersion += 1;
    sleepingChats.delete(session);
    session.hasUnreadReply = false;
    session.isWorking = true;
    session.runningPermission = item.settings.plan ? 'plan' : (item.settings.permissionMode ?? null);
    session.isStopping = false;
    session.usage = null;
    if (consumeDraft) {
      session.draft = '';
      session.pickedSkills = [];
      session.attachments = [];
      session.replyTarget = null;
    }
    commit();
    let assistantIndex = session.messages.length - 1;
    let lastPreview = performance.now(),
      preview = '';
    const buffer = createStreamBuffer((patch) => {
      if (turnByTab.get(tabId) !== controller) return;
      // A history load can prepend older messages while the answer streams.
      if (session.messages[assistantIndex]?.id !== assistant.id)
        assistantIndex = session.messages.findIndex((m) => m.id === assistant.id);
      const current = session.messages[assistantIndex];
      if (!current?.streaming) return;
      const next = applyStreamPatch(current, patch);
      const messages = session.messages.slice();
      messages[assistantIndex] = next;
      updateStreamSummary(session.messages, messages, assistantIndex);
      session.messages = messages;
      const now = performance.now();
      if (now - lastPreview >= 500 && next.markdown.slice(0, 240) !== preview) {
        lastPreview = now;
        preview = next.markdown.slice(0, 240);
        commit();
      } else channels(session).transcript.notify();
    });
    streams.set(tabId, buffer);
    const accepted = () => turnByTab.get(tabId) === controller;
    try {
      const result = await requestReply(
        workspace,
        tabId,
        item,
        history,
        controller.signal,
        (delta) => {
          if (accepted()) {
            confirmDraft();
            startNaming(delta);
            buffer.text(delta);
          }
        },
        (delta) => {
          if (accepted()) {
            confirmDraft();
            buffer.reasoning(delta);
          }
        },
        (update) => {
          if (accepted()) {
            confirmDraft();
            buffer.tool(update);
          }
        },
        (configWarning) => {
          if (turnByTab.get(tabId) !== controller || !isSessionAlive(tabId)) return;
          // A provider warning can arrive before the first turn is accepted.
          if (session.configWarnings.includes(configWarning)) return;
          session.configWarnings = [...session.configWarnings, configWarning];
          commit();
        },
        resume,
        (thread) => {
          if (turnByTab.get(tabId) !== controller || !isSessionAlive(tabId) || session.codexResume) return;
          confirmDraft();
          session.codexResume = thread;
          session.sourceSessionId = `codex:${thread.threadId}`;
          commit();
        },
        (catalog) => {
          if (turnByTab.get(tabId) !== controller || !isSessionAlive(tabId)) return;
          session.runtimeCommands = catalog;
          commit();
        },
        restored?.id,
        (approval) => {
          if (turnByTab.get(tabId) !== controller || !isSessionAlive(tabId)) return;
          buffer.flush();
          session.approval = approval
            ? { ...approval, agent, ...(session.mobileTaskId ? { mobileTaskId: session.mobileTaskId } : {}) }
            : null;
          commit();
        },
        discussion,
        assistant.id,
        session.agentSessions[agent] ?? null,
        (ref) => {
          if (!accepted() || !isSessionAlive(tabId)) return;
          session.agentSessions = { ...session.agentSessions, [agent]: ref };
          commit();
        },
        (catalog) => {
          if (!accepted() || !isSessionAlive(tabId)) return;
          if (!catalog.models.length) return;
          session.runtimeModels = { ...session.runtimeModels, [agent]: catalog.models };
          const selection = session.selections[agent];
          session.selections = {
            ...session.selections,
            [agent]: sessionModelSelection(catalog.models, catalog.current, selection),
          };
          commit();
        },
        { conversationId: session.changeId, changeTurn },
        (turn) => {
          if (!accepted() || !isSessionAlive(tabId)) return;
          session.changeTurn = Math.max(session.changeTurn, turn);
          session.messages = session.messages.map((message) =>
            message.id === assistant.id || message.id === user.id ? { ...message, changeTurn: turn } : message,
          );
          commit();
        },
      );
      if (turnByTab.get(tabId) !== controller) return false;
      buffer.flush();
      streams.delete(tabId);
      session.approval = null;
      session.runningPermission = null;
      if (result.interrupted) {
        stopSession(tabId, session);
        commit();
        return false;
      }
      turnByTab.delete(tabId);
      session.isWorking = false;
      session.isStopping = false;
      if (result.rejection) {
        const failure = result.rejection;
        restoreBeforeSend();
        // The notes shelf keeps a retryable copy. Do not also enqueue a second send.
        if (reviewNotes) appendNotice(session, { kind: 'error', text: failure.message });
        else session.queue = [...retryItems.map((row) => ({ ...row, failure })), ...session.queue];
        noteReply(context, true);
        commit();
        return false;
      }
      confirmDraft();
      startNaming();
      if (discussion && result.proposal) {
        const proposal = result.proposal;
        const draft = {
          ...discussion.config,
          requestId: crypto.randomUUID(),
          sourceMessage: assistant.id,
          previewId: proposal.previewId,
          projectPath: proposal.projectPath,
          goal: proposal.goal || discussion.config.goal,
        };
        if (agent === 'codex' && session.codexResume) draft.sourceThread = session.codexResume;
        if (proposal.plan) Object.assign(draft, planTasks(draft, proposal.plan, model.catalog));
        session.planning = { draft, ready: !!proposal.plan, branch: discussion.branch, starting: false };
      }
      session.usage = result.usage;
      // A turn from another provider starts a separate local continuation.
      if (agent !== 'codex' && session.codexResume) {
        session.codexResume = null;
        session.sourceSessionId = null;
      }
      session.messages = session.messages.map((message) => {
        if (message.id !== assistant.id) return message;
        const { streamingPhase: _phase, ...rest } = message;
        return {
          ...rest,
          streaming: false,
          workedSeconds: Math.max(0, Math.floor((Date.now() - start) / 1000)),
        };
      });
      if (!model.agentPrefs.overrides[targetAgent(session)].enabled) syncSessionAgent(session);
      noteReply(context, false);
      const head = session.queue[0];
      if (head && !head.failure && !session.editingQueueId && isSessionAlive(tabId) && (!restored || isRemote)) {
        const timer = window.setTimeout(() => {
          drainTimerByTab.delete(tabId);
          if (isSessionAlive(tabId) && !sleepingChats.has(session)) drainQueueFor(context, 'automatic');
          if (!turnByTab.has(tabId)) commit();
        }, 450);
        drainTimerByTab.set(tabId, timer);
      }
      commit();
      if (session.codexResume) void refreshSessionHistory(undefined, true);
      return true;
    } catch (e) {
      if (turnByTab.get(tabId) !== controller) return false;
      buffer.flush();
      streams.delete(tabId);
      session.approval = null;
      session.runningPermission = null;
      turnByTab.delete(tabId);
      const response = session.messages.find((message) => message.id === assistant.id);
      const accepted = agent === 'codex' && !resume && !!session.codexResume;
      const partial = accepted || !!(response?.markdown || response?.reasoning || response?.toolRun);
      if (session.isWorking) {
        session.isWorking = false;
        session.isStopping = false;
        session.messages = session.messages.map((message) => {
          if (!message.streaming) return message;
          const { streamingPhase: _phase, ...rest } = message;
          return {
            ...rest,
            streaming: false,
            stopped: true,
            failed: true,
            ...(message.toolRun ? { toolRun: interruptRunningTools(message.toolRun) } : {}),
            workedSeconds: Math.max(0, Math.round((Date.now() - message.timestamp) / 1000)),
          };
        });
      }
      if (!partial && !restored) {
        const restoreDraft =
          consumeDraft &&
          !(e instanceof UnconfirmedRemoteTurn) &&
          !wasQueued &&
          !draftTargets.has(session) &&
          !session.draft &&
          !session.attachments.length &&
          !session.replyTarget;
        restoreBeforeSend();
        if (restoreDraft) {
          session.draft = item.markdown;
          session.pickedSkills = item.pickedSkills ?? [];
          const held = queuedDrafts.get(item.id)?.[0];
          if (held) {
            draftTargets.set(session, held);
            queuedDrafts.delete(item.id);
          } else saveWorkspaceDraft(session, item.markdown, workspace);
          session.attachments = item.images;
          session.replyTarget = originalReply;
        } else if (!reviewNotes) {
          const failure = {
            code: 'unconfirmed',
            message: errorText(e),
            detail: '',
            ...(e instanceof UnconfirmedRemoteTurn ? { remoteTaskId: e.task } : {}),
          };
          // A merged send has one remote execution. Keep a single retry row
          // and all its saved draft revisions until that execution is resolved.
          if (failure.remoteTaskId && retryItems.length > 1) {
            queuedDrafts.set(
              item.id,
              retryItems.flatMap((row) => queuedDrafts.get(row.id) ?? []),
            );
            session.queue = [{ ...item, failure }, ...session.queue];
          } else session.queue = [...retryItems.map((row) => ({ ...row, failure })), ...session.queue];
          noteReply(context, true);
          commit();
          return false;
        }
      }
      if (!model.agentPrefs.overrides[targetAgent(session)].enabled) syncSessionAgent(session);
      appendNotice(session, { kind: 'error', text: errorText(e) });
      noteReply(context, true);
      commit();
      if (agent === 'codex' && session.codexResume) void refreshSessionHistory(undefined, true);
      return false;
    } finally {
      if (session.mobileTaskId === restored?.id) delete session.mobileTaskId;
      // An interrupted turn without a receipt remains recoverable after reload.
      // Release its in-memory reference unless the queue still owns a retry.
      if (!confirmed) {
        for (const row of retryItems) {
          if (!session.queue.some((queued) => queued.id === row.id)) queuedDrafts.delete(row.id);
        }
      }
    }

    function restoreBeforeSend() {
      session.changeTurn = changeTurn - 1;
      session.activeAgent = previousActiveAgent;
      if (!session.pendingSwitch) session.pendingSwitch = previousPendingSwitch;
      session.usage = previousUsage;
      if (!model.agentPrefs.overrides[targetAgent(session)].enabled) syncSessionAgent(session);
      session.messages = session.messages.filter(
        (message) => message.id !== assistant.id && message.id !== user.id && message.id !== switchEvent?.id,
      );
    }
  }

  function reorderQueuedFor(groupId: string, id: string, targetId: string, position: 'before' | 'after') {
    const context = resolveSession(groupId);
    if (!context) return;
    const { session } = context;
    const moved = session.queue.find((row) => row.id === id);
    const queue = session.queue.filter((row) => row.id !== id);
    const index = queue.findIndex((row) => row.id === targetId);
    if (!moved || index < 0) return;
    queue.splice(position === 'before' ? index : index + 1, 0, moved);
    session.queue = queue;
    commit();
  }

  function sendQueuedNowFor(groupId: string, id: string, retry = false) {
    const context = resolveSession(groupId);
    if (!context) return;
    const { session } = context;
    const item = session.queue.find((row) => row.id === id);
    if (item?.failure && (!retry || session.isWorking || session.isStopping || session.editingQueueId)) return;
    if (item) {
      void deliverFor(
        context,
        item,
        session.queue.filter((row) => row.id !== id),
      );
    }
  }

  function sendAllQueuedFor(groupId: string) {
    const context = resolveSession(groupId);
    if (!context) return;
    const { session, tabId } = context;
    const queue = session.queue;
    const head = queue[0];
    if (!head || queue.length < 2 || queue.some((row) => row.failure) || turnByTab.has(tabId) || queueBatchBlock(session)) {
      return;
    }
    let markdown = '';
    const pickedSkills: PickedSkill[] = [];
    for (const [index, row] of queue.entries()) {
      if (index) markdown += '\n\n---\n\n';
      markdown += `排队消息 #${index + 1}\n\n`;
      if (row.replyQuote) markdown += `引用：${row.replyQuote.excerpt}\n\n`;
      const start = markdown.length;
      markdown += row.markdown;
      if (row.pickedSkills) pickedSkills.push(...retainedPicks(markdown, row.pickedSkills, start));
    }
    const images = queue.flatMap((row) => row.images);
    void deliverFor(
      context,
      {
        id: newId(),
        targetAgent: head.targetAgent,
        settings: head.settings,
        markdown,
        timestamp: Date.now(),
        images,
        pickedSkills,
      },
      [],
    );
  }

  function rewindTarget(groupId: string, messageId: string) {
    const context = resolveSession(groupId);
    if (!context || groupOwner(groupId) !== activeEntry()) throw new Error('对话已切换，请重新选择消息');
    const { session, tabId } = context;
    if (session.isWorking || session.isStopping || session.loadingHistory || session.editingQueueId || drainTimerByTab.has(tabId))
      throw new Error('请等聊天和排队消息处理完毕后重试');
    const index = session.messages.findIndex((message) => message.id === messageId && message.role === 'user');
    const target = session.messages[index];
    if (!target) throw new Error('对话已变化，请重新选择消息');
    const messages = session.messages
      .slice(index + 1)
      .filter((message) => message.role === 'assistant' && message.kind !== 'harness-switch')
      .map((message) => message.id);
    return { session, tabId, index, target, messages, scope: fileScopeOf(model.workspace) };
  }

  function rewindEditors(preview: ChatRewindPreview) {
    const paths = new Set(preview.files.map((file) => file.path));
    const tabs = allGroups(activeWorkbench().root).flatMap((group) =>
      group.tabs.filter(
        (tab): tab is FileTabState => tab.kind === 'file' && !tab.sessionLog && !tab.gitView && paths.has(tab.path),
      ),
    );
    const blocked = tabs.find(
      (tab) => isDirtyFileTab(tab) || tab.moving || tab.saving || tab.reloading || tab.status === 'loading',
    );
    if (blocked) throw new Error(blocked.path + ' 存在未保存的编辑或正在读写，请处理后重试');
    return tabs;
  }

  function getActions(groupId: string): ChatActions {
    const existing = actionsByGroup.get(groupId);
    if (existing) return existing;
    const actions: ChatActions = {
      refreshModels,
      refreshWorkspace,
      chooseProject,
      openProject: async (path) => {
        await openProject(path);
      },
      switchBranch,
      toggleTheme: () => {
        shellActions.toggleTheme();
      },
      captureDictationTarget: (tabId) => {
        const context = resolveSession(groupId);
        if (!context || context.tabId !== tabId || !model.voice.enabled || model.settingsOpen) return null;
        starterSessions.delete(context.session);
        const workspace = model.activeKey;
        const { session } = context;
        const { draftVersion, editingQueueId } = session;
        const agent = targetAgent(session);
        // Check the live store, not a render snapshot: a poll can settle before React has unmounted the old pane.
        return (editorText) => {
          const current = resolveSession(groupId);
          return (
            model.voice.enabled &&
            !model.settingsOpen &&
            model.activeKey === workspace &&
            activeWorkbench().activeGroupId === groupId &&
            current?.tabId === tabId &&
            current.session === session &&
            session.draftVersion === draftVersion &&
            session.editingQueueId === editingQueueId &&
            targetAgent(session) === agent &&
            session.draft === editorText
          );
        };
      },
      setDraft: (draft, skills = []) => {
        const context = resolveSession(groupId);
        if (!context) return;
        const starter = starterSessions.delete(context.session);
        context.session.draft = draft;
        context.session.pickedSkills = skills;
        draftOwner = context.tabId;
        drafts.schedule(draftTarget(context.session), draft);
        if (starter) commit();
        else channels(context.session).pane.notify();
      },
      appendQuote: (quote) => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.draft = appendNativeChatQuote(context.session.draft, quote);
        saveWorkspaceDraft(context.session, context.session.draft);
        commit();
      },
      setReplyTarget: (replyTarget) => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.replyTarget = replyTarget;
        commit();
      },
      setFindOpen: (open) => {
        const context = resolveSession(groupId);
        if (!context || context.session.findOpen === open) return;
        context.session.findOpen = open;
        commit();
      },
      setFindQuery: (query) => {
        const context = resolveSession(groupId);
        if (!context || context.session.findQuery === query) return;
        context.session.findQuery = query;
        channels(context.session).pane.notify();
      },
      async previewRewind(messageId) {
        if (isRemote || !isMyGo()) throw new Error('文件回溯仅适用于本机桌面对话');
        const { scope, tabId, messages } = rewindTarget(groupId, messageId);
        const preview = await AppService.previewChatRewind(scope, tabId, messages);
        rewindEditors(preview);
        return preview;
      },
      async rewindTo(messageId, files) {
        const { session, tabId, index, target, messages, scope } = rewindTarget(groupId, messageId);
        if (files) {
          if (isRemote || !isMyGo() || model.workspaceBusy || model.gitBusy) throw new Error('当前工作区无法回溯文件');
          const tabs = rewindEditors(files);
          model.workspaceBusy = true;
          session.loadingHistory = true;
          for (const tab of tabs) {
            pendingDiskChecks.delete(tab);
            tab.moving = true;
          }
          commit();
          try {
            await AppService.restoreChatFiles(scope, tabId, messages, files.version);
          } finally {
            for (const tab of tabs) delete tab.moving;
            model.workspaceBusy = false;
            session.loadingHistory = false;
            commit();
          }
          for (const tab of tabs) void checkFileOnDisk(tab.id, new AbortController().signal);
          loadWorkspaceDetails(model.workspace);
          setToastInternal('已回溯 ' + files.files.length + ' 个文件');
        }
        if (!isRemote && isMyGo() && session.changeTurn > 0) {
          const from = target.changeTurn ?? session.messages.slice(0, index).filter((row) => row.role === 'user').length + 1;
          void AppService.rewindChatChanges(
            { path: scope.path, conversationId: session.changeId },
            from,
            session.changeTurn,
            !!files,
          ).catch(() => notifyToast('回溯已完成，未能更新变更记录的撤回状态'));
        }
        session.messages = session.messages.slice(0, index);
        session.planning = undefined;
        session.codexResume = null;
        session.agentSessions = {};
        session.runtimeModels = {};
        session.sourceSessionId = null;
        session.draftVersion++;
        session.draft = target.markdown;
        saveWorkspaceDraft(session, session.draft);
        session.pickedSkills = target.pickedSkills ?? [];
        session.attachments = target.images ? [...target.images] : [];
        const quote = target.replyQuote;
        session.replyTarget = quote
          ? {
              messageId: quote.messageId ?? '',
              author: quote.author,
              excerpt: quote.excerpt,
              ...(quote.label ? { agentLabel: quote.label } : {}),
            }
          : null;
        session.usage = null;
        session.historyStart = Math.min(session.historyStart, index);
        commit();
      },
      async addFiles(files) {
        const context = resolveSession(groupId);
        if (!context) return;
        const { session, tabId } = context;
        starterSessions.delete(session);
        const version = session.draftVersion;
        try {
          const currentKey = model.activeKey;
          const attachments = Array.isArray(files)
            ? await readAttachments(files, session.attachments.length)
            : await readDroppedImages(files.scope, files.images, session.attachments.length);
          if (!Array.isArray(files) && (currentKey !== model.activeKey || resolveSession(groupId)?.tabId !== tabId)) return;
          if (!isSessionAlive(tabId) || version !== session.draftVersion) return;
          if (session.attachments.length + attachments.length > 6) {
            failSession(session, '每条消息最多添加 6 个附件');
            return;
          }
          session.attachments = [...session.attachments, ...attachments];
          commit();
        } catch (e) {
          if (isSessionAlive(tabId) && version === session.draftVersion) failSession(session, errorText(e));
        }
      },
      applyImageEdit: (tabId, version, edit, send) => {
        const target = resolveSession(groupId);
        if (!target || target.tabId !== tabId || target.session.draftVersion !== version) {
          throw new Error('对话草稿已切换，请重新打开图片');
        }
        const { session } = target;
        // Resolving a preview blob can take time. Never send other draft content added in the meantime.
        if (send) {
          if (!canSendImage(session, edit.original)) throw new Error('草稿已更改，请先将图片添加到对话');
          const reason = sendBlockFor(session);
          if (reason) throw new Error(reason);
        }
        const next = applyImageEdit(session.attachments, session.draft, edit);
        starterSessions.delete(session);
        session.attachments = next.attachments;
        if (next.draft !== session.draft) {
          session.draft = next.draft;
          draftOwner = tabId;
          saveWorkspaceDraft(session, session.draft);
        }
        if (send) void submitFor(target, session.draft, false, true);
        else commit();
      },
      removeAttachment: (id) => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.attachments = context.session.attachments.filter((attachment) => attachment.id !== id);
        commit();
      },
      setOption: (id, value, agent) => setOptionFor(groupId, id, value, agent),
      switchTo: (agent) => switchToFor(groupId, agent),
      send: () => {
        const context = resolveSession(groupId);
        if (context) void submitFor(context, context.session.draft, false, true);
      },
      submitPrompt: (markdown) => {
        const context = resolveSession(groupId);
        if (context) void submitFor(context, markdown, false, false);
      },
      steer: () => {
        const context = resolveSession(groupId);
        if (context) void submitFor(context, context.session.draft, true, true);
      },
      stop: () => {
        const context = resolveSession(groupId);
        if (!context) return;
        stopSession(context.tabId, context.session);
        commit();
      },
      sendQueuedNow: (id, retry) => sendQueuedNowFor(groupId, id, retry),
      sendAllQueued: () => sendAllQueuedFor(groupId),
      reorderQueued: (id, targetId, position) => reorderQueuedFor(groupId, id, targetId, position),
      removeQueued: (id) => {
        const context = resolveSession(groupId);
        if (!context) return;
        const { session } = context;
        const removed = session.queue.find((row) => row.id === id);
        if (removed) forgetQueuedDraft(removed);
        session.queue = session.queue.filter((row) => row.id !== id);
        if (session.editingQueueId === id) session.editingQueueId = null;
        commit();
      },
      moveQueued: (id, direction) => {
        const context = resolveSession(groupId);
        if (!context) return;
        const { session } = context;
        const index = session.queue.findIndex((row) => row.id === id);
        const other = session.queue[index + (direction === 'up' ? -1 : 1)];
        if (other) reorderQueuedFor(groupId, id, other.id, direction === 'up' ? 'before' : 'after');
      },
      clearQueue: () => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.queue.forEach(forgetQueuedDraft);
        context.session.queue = [];
        context.session.editingQueueId = null;
        commit();
      },
      resumeQueue: () => {
        const context = resolveSession(groupId);
        if (context) drainQueueFor(context, 'manual');
      },
      beginEditQueued: (id) => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.editingQueueId = id;
        commit();
      },
      saveQueuedEdit: (id, markdown, images, skills) => {
        const context = resolveSession(groupId);
        if (!context) return;
        const { session } = context;
        if (images.length > 6) {
          failSession(session, '每条消息最多添加 6 个附件');
          return;
        }
        session.queue = session.queue.map((row) => {
          if (row.id !== id) return row;
          const [held, ...other] = queuedDrafts.get(row.id) ?? [];
          if (held) {
            const previous = held.revision;
            savedDrafts.save(held, markdown);
            if (held.revision !== previous && other.length) {
              for (const target of other) savedDrafts.save(target, '');
              queuedDrafts.set(row.id, [held]);
            }
          }
          const { failure: _failure, ...rest } = row;
          const pickedSkills = retainedPicks(markdown.trim(), skills, markdown.trimStart().length - markdown.length);
          return { ...rest, markdown: markdown.trim(), images, pickedSkills };
        });
        session.editingQueueId = null;
        commit();
      },
      cancelEditQueued: () => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.editingQueueId = null;
        commit();
      },
      dismissNotice: (id) => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.notices = context.session.notices.filter((notice) => notice.id !== id);
        commit();
      },
      pushNotice: (notice) => {
        const context = resolveSession(groupId);
        if (!context) return;
        appendNotice(context.session, notice);
        commit();
      },
      requestPicker: (id) => requestPickerFor(groupId, id),
      consumePickerRequest: () => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.pickerRequest = null;
        commit();
      },
      decidePlan: (id, action) => {
        const context = resolveSession(groupId);
        if (context) decidePlan(context, id, action);
      },
      runSlashCommand: (name, argument) => runSlashFor(groupId, name, argument),
      resumeHere: async (record, confirmed = false) => {
        const context = resolveSession(groupId);
        if (!context || context.session.resumeQuery === null) return;
        const { session } = context;
        const live = record.id.startsWith('live:');
        const replace = !live && record.projectPath === model.workspace.path;
        if (replace && (session.queue.length || session.attachments.length || session.replyTarget || session.draft)) {
          failSession(session, '请先处理此聊天的草稿、附件或排队消息');
          return;
        }
        if (replace && !confirmed && (session.isWorking || session.isStopping)) return;
        const mode = vaultCodexResume(record, model.workspace.path) && model.available.includes('codex') ? 'resume' : 'preview';
        session.resumeQuery = null;
        if (replace) stopSession(context.tabId, session);
        commit();
        await openSessionRecord(record, groupId, mode, replace ? context.tabId : undefined);
      },
      closeResume: () => {
        const session = resolveSession(groupId)?.session;
        if (session) {
          session.resumeQuery = null;
          commit();
        }
      },
      openMcpTray: () => openMcpTrayFor(groupId),
      closeMcpTray: () => closeMcpTrayFor(groupId),
      clearConversation: () => clearConversationFor(groupId),
      compactConversation: () => compactConversationFor(groupId),
      rotateSuggestion: () => {
        const context = resolveSession(groupId);
        if (!context) return;
        context.session.suggestionIndex += 1;
        commit();
      },
      forkFromMessage: (messageId) => forkFromMessageFor(groupId, messageId),
      requestHandoff: (trigger) => requestChatHandoff(groupId, trigger),
    };
    actionsByGroup.set(groupId, actions);
    return actions;
  }

  function forkFromMessageFor(groupId: string, messageId: string) {
    const context = resolveSession(groupId);
    if (!context) return;
    const workbench = activeWorkbench();
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const sourceTab = group.tabs.find((row) => row.id === context.tabId);
    if (!sourceTab || sourceTab.kind !== 'chat') return;
    const index = sourceTab.session.messages.findIndex((msg) => msg.id === messageId);
    if (index < 0) return;
    const forkIds = new Map<string, string>();
    const sliced = sourceTab.session.messages.slice(0, index + 1).map((msg) => {
      const { streamingPhase: _phase, ...rest } = msg;
      const id = newId();
      forkIds.set(msg.id, id);
      if (rest.replyQuote?.messageId) {
        rest.replyQuote = { ...rest.replyQuote, messageId: forkIds.get(rest.replyQuote.messageId) ?? '' };
      }
      return {
        ...rest,
        id,
        streaming: false,
      };
    });
    const targetMsg = sourceTab.session.messages[index];
    const forkAgent = targetMsg?.agent ?? sourceTab.session.activeAgent;
    const forkedTab = newChatTab(sourceTab.session, forkAgent);
    const baseTitle = tabTitle(sourceTab).replace(/^分支 · /, '');
    forkedTab.title = `分支 · ${baseTitle}`;
    forkedTab.session.messages = sliced;
    const through = targetMsg?.changeTurn ?? sliced.filter((row) => row.role === 'user').length;
    forkedTab.session.changeTurn = through;
    if (!isRemote && isMyGo() && through > 0) {
      void AppService.forkChatChanges(
        { path: model.workspace.path, conversationId: sourceTab.session.changeId },
        forkedTab.session.changeId,
        through,
      ).catch(() => notifyToast('分支已创建，未能继承变更记录'));
    }
    forkedTab.session.historyStart = Math.min(sourceTab.session.historyStart, sliced.length);
    forkedTab.session.selections = perAgent((id) => ({ ...sourceTab.session.selections[id] }));
    forkedTab.session.permissions = perAgent((id) => sourceTab.session.permissions[id]);
    forkedTab.session.interactionMode = sourceTab.session.interactionMode;
    placeConversation(workbench, group, forkedTab);
    setToastInternal('已从此回复创建新分支聊天');
    commit();
  }

  function chatSessionRecord(
    tab: ChatTabState,
    projectPath: string,
    projectName: string,
    forHandoff = false,
  ): SessionRecord | null {
    const summary = chatSummary(tab.session.messages);
    const { first, firstUser, last: msgs } = summary;
    if (!first) return null;
    const last = msgs.at(-1)!;
    const agent = tab.session.codexResume ? 'codex' : tab.session.activeAgent;
    const selectedModel = tab.session.selections[agent]?.model || '';
    const title = tabTitle(tab);
    const cached = liveRecords.get(tab);
    if (
      !forHandoff &&
      cached &&
      cached.messages === tab.session.messages &&
      cached.record.title === title &&
      cached.record.agent === agent &&
      cached.record.model === selectedModel &&
      cached.record.projectPath === projectPath &&
      cached.record.projectName === projectName &&
      cached.record.id === 'live:' + tab.id
    )
      return cached.record;
    const record: SessionRecord = {
      id: `live:${tab.id}`,
      agent,
      title: forHandoff ? tab.title?.trim() || firstUser?.markdown.trim().slice(0, 100) || tabTitle(tab) : tabTitle(tab),
      firstPrompt: firstUser?.markdown.trim().slice(0, forHandoff ? 2400 : 600) ?? '',
      preview: last?.markdown.replace(/\s+/g, ' ').trim().slice(0, 220) ?? '',
      previewRole: last?.role === 'user' ? 'user' : 'assistant',
      messages: msgs.slice(-4).map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: forHandoff ? m.markdown.trim() : m.markdown.replace(/\s+/g, ' ').trim().slice(0, 180),
      })),
      messageCount: summary.count,
      model: selectedModel,
      projectPath,
      projectName,
      filePath: '',
      createdAt: first.timestamp ?? Date.now(),
      updatedAt: last.timestamp ?? Date.now(),
    };
    if (!forHandoff) liveRecords.set(tab, { messages: tab.session.messages, record });
    return record;
  }

  function requestChatHandoff(groupId: string, trigger?: HTMLElement) {
    const context = resolveSession(groupId);
    if (!context || context.session.loadingHistory) return;
    const tab = findChatTabById(context.tabId)?.tab;
    if (!tab) return;
    const indexed = model.sessionHistory.find(
      (row) => row.id === tab.session.sourceSessionId && row.projectPath === model.workspace.path,
    );
    const replay = indexed && tab.session.messages.every((m) => m.id.startsWith(indexed.id + ':'));
    const record = replay
      ? indexed
      : chatSessionRecord(tab, model.workspace.path, model.workspace.path.split(/[\\/]/).filter(Boolean).at(-1) ?? '', true);
    if (!record) return notifyToast('没有可用于在新会话中继续的上下文');
    shellActions.requestSessionHandoff(record, groupId, trigger);
  }

  function createTabFor(groupId?: string, agent?: AgentId) {
    const workbench = activeWorkbench();
    const targetId = groupId ?? workbench.activeGroupId;
    const group = findGroup(workbench.root, targetId);
    if (!group) return;
    const previous = activeChatSessionFor(targetId, workbench);
    const tab = newChatTab(previous, agent);
    delete workbench.lastClosed;
    rememberEmpty(model.activeKey, false);
    workbench.rememberedEmpty = false;
    placeConversation(workbench, group, tab);
    commit();
    return tab;
  }

  function pruneEmptyGroup(workbench: Workbench, groupId: string) {
    const group = findGroup(workbench.root, groupId);
    if (!group || group.tabs.length > 0 || countGroups(workbench.root) <= 1) return;
    const result = removeLeaf(workbench.root, groupId);
    if (result.node) {
      workbench.root = result.node;
      if (workbench.activeGroupId === groupId) workbench.activeGroupId = firstGroupId(result.node);
      if (expandedGroupId === groupId) expandedGroupId = null;
    }
  }

  function askToStop(request: RunningTabClose) {
    if (model.runningTabClose || model.bulkTabClose || model.dirtyFileClose || model.pinnedTabClose) return;
    model.runningTabClose = request;
    commit();
  }

  // Inspection is asynchronous. A restarted PTY or a different set of splits
  // must not inherit the close decision made for the original processes.
  const checkingTerminals = new Set<string>();
  function checkTerminals(key: string, title: string, getPanes: () => TerminalPaneState[], close: () => void) {
    const panes = getPanes();
    const ids = panes.flatMap((pane) => (pane.ptyId ? [pane.ptyId] : []));
    if (!model.confirmRunningClose || !isMyGo() || !ids.length) return close();
    if (checkingTerminals.has(key)) return;
    checkingTerminals.add(key);
    const snapshot = panes.map(({ ptyId, restartVersion }) => ({ ptyId, restartVersion }));
    const valid = () => {
      const current = getPanes();
      return (
        current.length === panes.length &&
        current.every(
          (pane, index) =>
            pane === panes[index] &&
            pane.ptyId === snapshot[index]?.ptyId &&
            pane.restartVersion === snapshot[index]?.restartVersion,
        )
      );
    };
    void AppService.terminalHasWork(ids)
      .catch(() => true)
      .then((busy) => {
        checkingTerminals.delete(key);
        if (!valid() || model.runningTabClose || model.bulkTabClose || model.dirtyFileClose || model.pinnedTabClose) return;
        if (busy)
          askToStop({
            title,
            kind: 'terminal',
            confirm: () => {
              if (valid()) close();
            },
          });
        else close();
      });
  }

  function closeTabFor(groupId: string, tabId: string, bypassPinnedConfirm = false, discardFile = false, stop = false) {
    if (model.runningTabClose) return;
    const workbench = groupOwner(groupId)?.workbench;
    if (!workbench) return;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const tab = group.tabs.find((row) => row.id === tabId);
    if (!tab) return;
    const closeBlock = tabCloseBlock(
      {
        kind: tab.kind,
        pinned: !!tab.pinned,
        ...(tab.kind === 'file' ? { saving: tab.saving, dirty: isDirtyFileTab(tab) } : {}),
        ...(tab.kind === 'chat' ? { running: tab.session.isWorking, queued: tab.session.queue.length > 0 } : {}),
      },
      { confirmPinned: model.confirmPinnedTabClose, bypassPinnedConfirm, discardFile },
    );
    if (closeBlock === 'saving-file') {
      notifyToast('请等待文件保存完成');
      return;
    }
    if (tab.kind === 'file' && notebookBusy(tab) && closeBlock !== 'pinned-confirm') {
      const run = notebookRun(tab);
      if (model.confirmRunningClose) {
        askToStop({
          kind: 'notebook',
          title: tabTitle(tab),
          confirm: () => {
            if (findFileTab(tabId) !== tab) return;
            if (notebookRun(tab) === run) closeNotebook(tab);
            closeTabFor(groupId, tabId, bypassPinnedConfirm);
          },
        });
        return;
      }
      closeNotebook(tab);
    }
    if (closeBlock === 'dirty-file') {
      if (model.dirtyFileClose || model.bulkTabClose || model.pinnedTabClose) return;
      model.dirtyFileClose = { groupId, tabId, title: tabTitle(tab), remaining: [] };
      activateTabFor(groupId, tabId);
      commit();
      return;
    }
    if (
      closeBlock === 'pinned-confirm' ||
      (closeBlock === 'running-chat' && tab.pinned && model.confirmPinnedTabClose && !bypassPinnedConfirm)
    ) {
      if (!model.pinnedTabClose) {
        model.pinnedTabClose = { groupId, tabId, title: tabTitle(tab) };
        commit();
      }
      return;
    }
    if (tab.kind === 'chat' && closeBlock === 'running-chat') {
      if (!stop && model.confirmRunningClose) {
        const controller = turnByTab.get(tabId);
        const session = tab.session;
        askToStop({
          kind: 'chat',
          title: tabTitle(tab),
          confirm: () => {
            if (findChatTabById(tabId)?.session !== session) return;
            const latest = turnByTab.get(tabId);
            closeTabFor(groupId, tabId, bypassPinnedConfirm, false, !latest || latest === controller);
          },
        });
        return;
      }
      stopSession(tabId, tab.session);
    }
    if (tab.kind === 'terminal') {
      if (!stop)
        return checkTerminals(
          tab.id,
          tabTitle(tab),
          () => (terminalTabInGroup(groupId, tabId) === tab ? [tab.pane] : []),
          () => closeTabFor(groupId, tabId, bypassPinnedConfirm, false, true),
        );
      closeTerminalProcesses(tab);
    }
    updateGroupAfterClose(
      workbench,
      group,
      group.tabs.filter((row) => row.id !== tabId),
    );
    commit();
  }

  function closeSessionTabs(
    key: string,
    onClosed: (key: string) => void,
    confirmed?: ReadonlyMap<SessionState, AbortController | undefined>,
  ) {
    if (model.runningTabClose || model.bulkTabClose || model.dirtyFileClose || model.pinnedTabClose) return;
    const ids = new Set<string>();
    let resolvedKey = key;
    for (const identity of shellSnapshot.sessionIdentities.values())
      if (identity.local === key && identity.source) resolvedKey = identity.source;
    for (const [id, identity] of shellSnapshot.sessionIdentities)
      if (identity.local === key || identity.source === resolvedKey) ids.add(id);
    const targets = Object.values(model.entries).flatMap(({ workbench }) =>
      allGroups(workbench.root).map((group) => ({
        workbench,
        group,
        tabs: group.tabs.filter((tab): tab is ChatTabState => tab.kind === 'chat' && ids.has('live:' + tab.id)),
      })),
    );
    const running = targets.flatMap(({ tabs }) => tabs.filter((tab) => tab.session.isWorking || tab.session.queue.length));
    if (
      model.confirmRunningClose &&
      running.some((tab) => !confirmed?.has(tab.session) || confirmed.get(tab.session) !== turnByTab.get(tab.id))
    ) {
      const turns = new Map(running.map((tab) => [tab.session, turnByTab.get(tab.id)]));
      askToStop({
        kind: 'chat',
        title: running.length === 1 ? tabTitle(running[0]!) : '这些会话',
        confirm: () => closeSessionTabs(key, onClosed, turns),
      });
      return;
    }
    for (const { workbench, group, tabs } of targets) {
      if (!tabs.length) continue;
      for (const tab of tabs) if (tab.session.isWorking || tab.session.queue.length) stopSession(tab.id, tab.session);
      updateGroupAfterClose(
        workbench,
        group,
        group.tabs.filter((tab) => !ids.has('live:' + tab.id)),
      );
    }
    const revision = model.revision;
    onClosed(resolvedKey);
    if (model.revision === revision) commit();
  }

  function updateGroupAfterClose(workbench: Workbench, group: WorkbenchGroup, remaining: WorkbenchTab[], transferred = false) {
    if (!transferred) {
      const kept = new Set(remaining.map((tab) => tab.id));
      for (const tab of group.tabs) {
        if (kept.has(tab.id)) continue;
        if (tab.kind === 'file') snapshots.clear(tab);
        if (tab.kind === 'chat') workbench.lastClosed = tab;
        // Read regular files afresh. Never replay a terminal command or resurrect a trashed log.
        if (tab.kind === 'file' && tab.blankReceipt) {
          const sibling = allGroups(workbench.root)
            .flatMap((g) => (g.id === group.id ? remaining : g.tabs))
            .find((other): other is FileTabState => other.kind === 'file' && !other.readOnly && other.path === tab.path);
          if (sibling) sibling.blankReceipt = tab.blankReceipt;
          else finishBlank(tab, !tab.content && !isDirtyFileTab(tab));
          continue;
        }
        if (tab.kind === 'file' && !tab.sessionLog && tab.markdownMode !== 'preview')
          workbench.lastClosed = { kind: 'file', path: tab.path, ...(tab.gitView ? { gitView: tab.gitView } : {}) };
      }
    }
    const activeId = activeAfterRemoval(group, remaining);
    const focused = workbench === activeWorkbench() && workbench.activeGroupId === group.id;
    workbench.root = mapGroupNode(workbench.root, group.id, () => selectGroupTab(group, remaining, activeId));
    pruneEmptyGroup(workbench, group.id);
    if (!remaining.length) {
      actionsByGroup.delete(group.id);
      const cells = visiblePanes(grid);
      const slot = cells.findIndex((cell) => cell.id === group.id);
      grid = retainPanes(grid, (id) => id !== group.id);
      if (focused && slot >= 0) {
        const next = visiblePanes(grid);
        const restored = cells[slot]?.background[0];
        const neighbor =
          restored ?? next.find((cell) => findGroup(workbench.root, cell.id))?.id ?? next[Math.min(slot, next.length - 1)]?.id;
        if (neighbor && findGroup(workbench.root, neighbor)) workbench.activeGroupId = neighbor;
        else if (neighbor) {
          // Finish closing before asking the host to select the restored project.
          const expected = workbench.activeGroupId;
          queueMicrotask(() => {
            if (
              activeWorkbench() === workbench &&
              workbench.activeGroupId === expected &&
              visiblePanes(grid).some((cell) => cell.id === neighbor)
            )
              setActiveGroupFor(neighbor);
          });
        }
      }
    }
    if (rootState('', workbench.root) === 'workspace') return;
    const owner = Object.entries(model.entries).find(([, entry]) => entry.workspace.path && entry.workbench === workbench);
    if (owner) {
      rememberEmpty(owner[0], true);
      workbench.rememberedEmpty = true;
    }
    if (workbench !== activeWorkbench()) return;
    // The landing state is a real navigation entry. Back can restore the closed tab.
    const current = navHistory[navIndex];
    if (current && 'workspaceKey' in current && current.workspaceKey === model.activeKey && current.tabId !== null) {
      pushNavigation({ workspaceKey: model.activeKey, groupId: workbench.activeGroupId, tabId: null });
    }
    // Keep the right sidebar's independent open state and selected panel.
  }

  function enterWorkspace() {
    const wb = activeWorkbench();
    if (wb.sleeping) {
      for (const group of allGroups(wb.root))
        for (const tab of group.tabs) if (tab.kind === 'chat') sleepingChats.delete(tab.session);
      delete wb.sleeping;
      commit();
    }
    if (rootState(model.workspace.path, wb.root) !== 'welcome') return;
    drafts.flush();
    if (!recoverDrafts(model.workspace, wb)) return shellActions.createTab();
    separateRestoredChats(wb);
    rememberEmpty(model.activeKey, false);
    wb.visited = Date.now();
    commit();
  }

  function reopenClosedTab() {
    const wb = activeWorkbench();
    const closed = wb.lastClosed;
    const group = findGroup(wb.root, wb.activeGroupId);
    if (!closed || !group || model.workspaceBusy) return;
    delete wb.lastClosed;
    if (closed.kind === 'file')
      return closed.gitView ? openGitView(closed.gitView, 'permanent', group.id) : openFileFor(closed.path, group.id);
    const tab = { ...closed, id: newId(), pinned: false };
    placeConversation(wb, group, tab);
    commit();
  }

  function bulkCloseTargets(group: WorkbenchGroup, kind: BulkTabClose['kind'], keepTabId: string | null) {
    if (keepTabId && !group.tabs.some((tab) => tab.id === keepTabId)) return [];
    return group.tabs.filter((tab) => !tab.pinned && (kind === 'editors' ? tab.kind === 'file' : tab.id !== keepTabId));
  }

  function requestBulkTabClose(groupId: string, kind: BulkTabClose['kind'], keepTabId: string | null) {
    if (model.bulkTabClose || model.pinnedTabClose || model.dirtyFileClose || model.runningTabClose) return;
    const group = findGroup(activeWorkbench().root, groupId);
    if (!group) return;
    const tabIds = bulkCloseTargets(group, kind, keepTabId).map((tab) => tab.id);
    if (tabIds.length === 0) return;
    model.bulkTabClose = { groupId, kind, keepTabId, tabIds };
    commit();
  }

  function resolveBulkTabClose(confirm: boolean) {
    const request = model.bulkTabClose;
    if (!request) return;
    model.bulkTabClose = null;
    const workbench = activeWorkbench();
    const group = findGroup(workbench.root, request.groupId);
    if (confirm && group) {
      const selected = new Set(request.tabIds);
      const closing = new Set<string>();
      const pendingFiles: string[] = [];
      let runningChats = false;
      let savingFiles = false;
      for (const tab of bulkCloseTargets(group, request.kind, request.keepTabId)) {
        if (!selected.has(tab.id)) continue;
        if (tab.kind === 'file' && notebookBusy(tab)) {
          savingFiles = true;
          continue;
        }
        const decision = bulkCloseDecision({
          kind: tab.kind,
          pinned: !!tab.pinned,
          ...(tab.kind === 'file' ? { saving: tab.saving, dirty: isDirtyFileTab(tab) } : {}),
          ...(tab.kind === 'chat' ? { running: tab.session.isWorking, queued: tab.session.queue.length > 0 } : {}),
        });
        if (decision === 'keep') {
          if (tab.kind === 'file' && tab.saving) savingFiles = true;
          if (tab.kind === 'chat' && (tab.session.isWorking || tab.session.queue.length > 0)) runningChats = true;
        } else if (decision === 'confirm-dirty') pendingFiles.push(tab.id);
        else {
          if (tab.kind === 'terminal') closeTerminalProcesses(tab);
          closing.add(tab.id);
        }
      }
      if (closing.size)
        updateGroupAfterClose(
          workbench,
          group,
          group.tabs.filter((tab) => !closing.has(tab.id)),
        );
      if (runningChats || savingFiles) setToastInternal('正在保存的文件、运行中的笔记本和对话会保留，请完成后再关闭');
      advanceDirtyFileClose(request.groupId, pendingFiles);
    }
    commit();
  }

  function advanceDirtyFileClose(groupId: string, tabIds: readonly string[]) {
    for (const [index, tabId] of tabIds.entries()) {
      const group = findGroup(activeWorkbench().root, groupId);
      const tab = group?.tabs.find((row) => row.id === tabId);
      if (tab?.kind !== 'file' || tab.pinned || tab.saving) continue;
      if (!isDirtyFileTab(tab)) {
        closeTabFor(groupId, tabId, true);
        continue;
      }
      model.dirtyFileClose = { groupId, tabId, title: tabTitle(tab), remaining: tabIds.slice(index + 1) };
      activateTabFor(groupId, tabId);
      return;
    }
  }

  function setTabTitleFor(groupId: string, tabId: string, title: string) {
    const workbench = groupOwner(groupId)?.workbench;
    if (!workbench) return;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const tab = group.tabs.find((row) => row.id === tabId);
    if (!tab) return;
    const next = title.trim();
    if (tab.kind === 'file') tab.title = next || tab.path.split('/').pop() || '文件';
    else if (tab.kind === 'terminal') tab.title = next || '终端';
    else if (next) tab.title = next;
    else delete tab.title;
    commit();
  }

  function setTabColorFor(groupId: string, tabId: string, color: string | null) {
    const workbench = groupOwner(groupId)?.workbench;
    if (!workbench) return;
    const group = findGroup(workbench.root, groupId);
    const tab = group?.tabs.find((row) => row.id === tabId);
    if (!tab) return;
    tab.color = color;
    commit();
  }

  function togglePinFor(groupId: string, tabId: string) {
    const workbench = groupOwner(groupId)?.workbench;
    if (!workbench) return;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const tab = group.tabs.find((row) => row.id === tabId);
    if (!tab) return;
    if (tab.kind === 'file') delete tab.preview;
    tab.pinned = !tab.pinned;
    const siblings = group.tabs.filter((row) => row.id !== tabId);
    group.tabs = [...siblings.filter((row) => row.pinned), tab, ...siblings.filter((row) => !row.pinned)];
    commit();
  }

  // Focusing a pane never performs a checkout. The host verifies its ref and
  // selection before the sidebar and project-wide actions change ownership.
  // Host selection mutates the native active path. Serialize it, retaining
  // only the last click, including a return to the original pane or a Bot.
  let selectingPane = false;
  let nextPaneFocus: (() => void) | undefined;
  function focusOwner(groupId: string, selected: () => void) {
    if (selectingPane) {
      nextPaneFocus = () => focusOwner(groupId, selected);
      return;
    }
    const owner = groupOwner(groupId);
    if (!owner) return;
    if (owner === activeEntry()) {
      pluginFocus = '';
      return selected();
    }
    const { path, branch, detached } = owner.workspace;
    if (path === model.workspace.path) return;
    selectingPane = true;
    void changeWorkspace(
      () => AppService.selectWorkspaceAtRef(path, branch, detached),
      false,
      () => {
        if (!nextPaneFocus && owner === activeEntry()) selected();
      },
    ).finally(() => {
      selectingPane = false;
      const latest = nextPaneFocus;
      nextPaneFocus = undefined;
      latest?.();
    });
  }

  function activateTabFor(groupId: string, tabId: string, revealFile = false) {
    focusOwner(groupId, () => {
      const workbench = activeWorkbench();
      const group = findGroup(workbench.root, groupId);
      const tab = group?.tabs.find((row) => row.id === tabId);
      if (!group || !tab) return;
      const changed = group.activeTabId !== tabId;
      const unread = tab.kind === 'chat' && tab.session.hasUnreadReply;
      if (tab.kind === 'chat' && unread) tab.session.hasUnreadReply = false;
      if (changed && tab.kind !== 'file' && visiblePanes(grid).some((cell) => cell.id === groupId)) {
        // A preview or restored group may cover a previous conversation.
        // Opening that conversation follows the same fill rule as a new one.
        removeTabFromGroup(workbench, group, tabId);
        attachGroup(workbench, groupId, newGroup(tab));
      } else {
        if (!changed && !unread && !revealFile && shellSnapshot.activeGroupId === groupId && workbench.activeGroupId === groupId)
          return;
        if (changed) workbench.root = mapGroupNode(workbench.root, groupId, () => selectGroupTab(group, group.tabs, tabId));
        workbench.activeGroupId = groupId;
      }
      commit();
    });
  }

  function setActiveGroupFor(groupId: string) {
    if (pluginGroups.has(groupId)) {
      if (selectingPane) nextPaneFocus = () => setActiveGroupFor(groupId);
      if (pluginFocus !== groupId) {
        pluginFocus = groupId;
        commit();
      }
      return;
    }
    focusOwner(groupId, () => {
      const workbench = activeWorkbench();
      if (!findGroup(workbench.root, groupId) || (workbench.activeGroupId === groupId && shellSnapshot.activeGroupId === groupId))
        return;
      workbench.activeGroupId = groupId;
      commit();
    });
  }

  function removeTabFromGroup(workbench: Workbench, source: WorkbenchGroup, tabId: string) {
    const tabs = source.tabs.filter((row) => row.id !== tabId);
    workbench.root = mapGroupNode(workbench.root, source.id, () =>
      selectGroupTab(source, tabs, activeAfterRemoval(source, tabs)),
    );
    pruneEmptyGroup(workbench, source.id);
  }

  function moveTabFor(
    sourceGroupId: string,
    tabId: string,
    targetGroupId: string,
    anchorTabId: string | null,
    side: SplitSide = 'before',
  ) {
    if (sourceGroupId !== targetGroupId) {
      if (shellSnapshot.paneGroups.get(sourceGroupId)?.group.activeTabId !== tabId) return;
      grid = swapPanes(grid, sourceGroupId, targetGroupId);
      commit();
      return;
    }
    const wb = activeWorkbench();
    const source = findGroup(wb.root, sourceGroupId);
    const tab = source?.tabs.find((row) => row.id === tabId);
    if (!source || !tab || anchorTabId === tabId) return;
    if (tab.kind === 'file') delete tab.preview;
    const tabs = insertTab(source.tabs, tab, anchorTabId, side);
    wb.root = mapGroupNode(wb.root, sourceGroupId, () => ({ ...source, tabs }));
    commit();
  }

  function splitGroupFor(groupId: string, direction: SplitDirection) {
    if (splitInto(groupId, direction)) commit();
  }

  function terminalTabInGroup(groupId: string, tabId: string) {
    const owner = groupOwner(groupId);
    const tab = owner && findGroup(owner.workbench.root, groupId)?.tabs.find((row) => row.id === tabId);
    return tab?.kind === 'terminal' ? tab : undefined;
  }

  function closeTerminalProcess(pane: TerminalPaneState) {
    if (pane.ptyId && isMyGo()) void AppService.terminalClose(pane.ptyId).catch(() => {});
  }

  function closeTerminalProcesses(tab: TerminalTabState) {
    closeTerminalProcess(tab.pane);
  }

  function splitTerminalPane(groupId: string, tabId: string, direction: SplitDirection) {
    const tab = terminalTabInGroup(groupId, tabId);
    const source = tab?.pane;
    if (!tab || !source) return;
    const pane: TerminalPaneState = {
      id: newId(),
      title: source.workspacePath.split('/').filter(Boolean).pop() || '终端',
      workspacePath: source.workspacePath,
      command: '',
      ptyId: null,
      status: 'starting',
      error: '',
      ...(source.ptyId ? { inheritCwdFrom: source.ptyId } : {}),
    };
    if (splitInto(groupId, direction, { id: newId(), kind: 'terminal', title: pane.title, command: '', pane })) commit();
  }

  function splitGroupWithTabFor(
    sourceGroupId: string,
    tabId: string,
    targetGroupId: string,
    direction: SplitDirection,
    side: SplitSide,
  ) {
    const source = shellSnapshot.paneGroups.get(sourceGroupId)?.group;
    if (!source || source.activeTabId !== tabId || !shellSnapshot.paneGroups.has(targetGroupId)) return;
    if (sourceGroupId === targetGroupId) {
      if (source.tabs.length <= 1 || !splitOptions(grid, targetGroupId)[direction]) return;
      const tab = source.tabs.find((row) => row.id === tabId);
      if (!tab || groupOwner(sourceGroupId) !== activeEntry()) return;
      const wb = activeWorkbench();
      removeTabFromGroup(wb, source, tabId);
      const next = newGroup(tab);
      grid = splitPane(grid, targetGroupId, next.id, direction, side);
      attachGroup(wb, targetGroupId, next);
    } else {
      grid = movePane(grid, sourceGroupId, targetGroupId, direction, side);
    }
    commit();
  }

  function closePaneFor(groupId: string, stop = false) {
    const pluginTask = pluginGroups.get(groupId)?.pluginTask;
    if (pluginTask) {
      if (!pluginTask.task.completedAt) model.pluginTaskClose = pluginTask.task;
      else detachPluginTask(groupId);
      commit();
      return;
    }
    if (model.runningTabClose) return;
    const workbench = groupOwner(groupId)?.workbench;
    if (!workbench) return;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    if (shellSnapshot.paneCount <= 1) {
      if (group.launcher && !group.tabs.length) {
        group.launcher = false;
        updateGroupAfterClose(workbench, group, []);
        commit();
      }
      return;
    }
    if (group.tabs.some((tab) => tab.kind === 'file' && notebookBusy(tab))) {
      notifyToast('请先停止当前窗格中运行的笔记本');
      return;
    }
    const unsaved = group.tabs.some((tab) => tab.kind === 'file' && (isDirtyFileTab(tab) || tab.saving));
    if (unsaved) {
      notifyToast('当前窗格有未保存的文件，请先保存或关闭该文件标签页');
      return;
    }
    if (!stop && group.tabs.some((tab) => !tab.pinned && tab.kind === 'terminal')) {
      return checkTerminals(
        groupId,
        '拆分窗格',
        () =>
          findGroup(workbench.root, groupId)?.tabs.flatMap((tab) => (tab.kind === 'terminal' && !tab.pinned ? [tab.pane] : [])) ??
          [],
        () => closePaneFor(groupId, true),
      );
    }
    const blocked = group.tabs.some(
      (tab) => !tab.pinned && tab.kind === 'chat' && (tab.session.isWorking || tab.session.queue.length > 0),
    );
    const remaining = group.tabs.filter(
      (tab) => tab.pinned || (tab.kind === 'chat' && (tab.session.isWorking || tab.session.queue.length > 0)),
    );
    for (const tab of group.tabs) {
      if (tab.kind === 'terminal' && !tab.pinned) closeTerminalProcesses(tab);
    }
    if (remaining.length === 0 || remaining.length !== group.tabs.length) {
      updateGroupAfterClose(workbench, group, remaining);
      commit();
    }
    if (blocked) notifyToast('当前窗格有正在运行或排队中的对话，请先停止后再关闭');
  }

  const pendingSessionLogOpens = new Map<string, Promise<void>>();
  async function openSessionLog(record: SessionRecord, requestedGroupId?: string) {
    if (!isMyGo() || !record.filePath) {
      notifyToast('此会话日志无法在桌面工作区中读取');
      return;
    }
    const workbench = activeWorkbench();
    const groupId = requestedGroupId ?? workbench.activeGroupId;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const key = JSON.stringify([record.agent, record.id, record.filePath]);
    const pending = pendingSessionLogOpens.get(key);
    if (pending) return pending;
    const open = (async () => {
      try {
        const preview = await AppService.readSessionLog(record.agent, record.id, record.filePath);
        const currentGroup = findGroup(workbench.root, groupId);
        if (!currentGroup) return;
        const existing = currentGroup.tabs.find(
          (tab) =>
            tab.kind === 'file' &&
            tab.sessionLog?.agent === record.agent &&
            tab.sessionLog.id === record.id &&
            tab.sessionLog.filePath === record.filePath,
        );
        if (existing?.kind === 'file') {
          existing.content = preview.text;
          existing.sessionLog = { agent: record.agent, id: record.id, filePath: record.filePath, updatedAt: record.updatedAt };
          existing.sessionLogTruncated = preview.truncated;
          delete existing.sessionLogError;
          existing.status = 'ready';
          activateTabFor(groupId, existing.id);
          return;
        }
        const name = record.filePath.split(/[\\/]/).pop() || 'session.jsonl';
        const tab: FileTabState = {
          id: newId(),
          kind: 'file',
          title: name,
          path: record.filePath,
          projectPath: record.projectPath || model.workspace.path,
          readOnly: true,
          sessionLog: { agent: record.agent, id: record.id, filePath: record.filePath, updatedAt: record.updatedAt },
          sessionLogTruncated: preview.truncated,
          content: preview.text,
          status: 'ready',
          error: '',
        };
        workbench.root = mapGroupNode(workbench.root, groupId, () =>
          selectGroupTab(currentGroup, [...currentGroup.tabs, tab], tab.id),
        );
        workbench.activeGroupId = groupId;
        expandedGroupId = null;
        commit();
      } catch (error) {
        notifyToast(`无法打开会话日志：${errorText(error)}`);
      }
    })();
    pendingSessionLogOpens.set(key, open);
    try {
      await open;
    } finally {
      if (pendingSessionLogOpens.get(key) === open) pendingSessionLogOpens.delete(key);
    }
  }

  async function refreshSessionLog(tabId: string) {
    const tab = findFileTab(tabId);
    const source = tab?.sessionLog;
    if (!tab || !source || !isMyGo()) return;
    try {
      const preview = await AppService.readSessionLog(source.agent, source.id, source.filePath);
      if (findFileTab(tabId) !== tab || tab.sessionLog !== source) return;
      tab.content = preview.text;
      tab.sessionLogTruncated = preview.truncated;
      delete tab.sessionLogError;
      commit();
    } catch (error) {
      if (findFileTab(tabId) !== tab || tab.sessionLog !== source) return;
      tab.sessionLogError = errorText(error);
      commit();
    }
  }

  function placeEditor(group: WorkbenchGroup, tab: FileTabState, mode: 'preview' | 'permanent' | 'split') {
    const wb = activeWorkbench();
    if (!(mode === 'split' && group.tabs.length && splitInto(group.id, 'row', tab))) {
      const tabs = [...group.tabs];
      if (mode === 'preview' && model.previewTabs) tab.preview = true;
      const replace = tab.preview
        ? tabs.findIndex(
            (row) =>
              row.kind === 'file' &&
              row.preview &&
              !row.pinned &&
              !row.saving &&
              !row.reloading &&
              !notebookOpen(row) &&
              !isDirtyFileTab(row),
          )
        : -1;
      if (replace < 0) tabs.push(tab);
      else tabs[replace] = tab;
      wb.root = mapGroupNode(wb.root, group.id, () => selectGroupTab(group, tabs, tab.id));
      wb.activeGroupId = group.id;
    }
    if (expandedGroupId !== wb.activeGroupId) expandedGroupId = null;
    commit();
  }

  function openGitView(
    view: GitView,
    mode: 'preview' | 'permanent' | 'split' = 'permanent',
    groupId?: string,
    location?: FileTabState['revealLocation'],
  ) {
    const wb = activeWorkbench();
    if (!model.workspace.path || model.workspaceBusy) return;
    const group = findGroup(wb.root, groupId ?? wb.activeGroupId);
    if (!group) return;
    const existing = group.tabs.find((row) => row.kind === 'file' && row.gitView && gitViewKey(row.gitView) === gitViewKey(view));
    if (mode !== 'split' && existing?.kind === 'file') {
      if (mode === 'permanent') delete existing.preview;
      if (location) existing.revealLocation = location;
      activateTabFor(group.id, existing.id, true);
      return;
    }
    placeEditor(
      group,
      {
        id: newId(),
        kind: 'file',
        gitView: view,
        ...(location ? { revealLocation: location } : {}),
        title: gitViewTitle(view),
        projectPath: model.workspace.path,
        path: view.kind === 'file' ? view.path : '',
        readOnly: true,
        status: 'ready',
        content: '',
        error: '',
      },
      mode,
    );
  }

  function openPreviewTab(project: string, path: string) {
    const wb = activeWorkbench();
    const group = findGroup(wb.root, wb.activeGroupId);
    if (!group || !project || model.workspace.path !== project || model.workspaceBusy)
      throw new Error('项目已切换，请重新打开文件');
    const tab: FileTabState = {
      id: newId(),
      kind: 'file',
      title: path.split('/').pop() || path,
      path,
      projectPath: project,
      readOnly: true,
      previewOnly: true,
      content: '',
      status: 'loading',
      error: '',
    };
    leaveRailPages();
    placeEditor(group, tab, 'permanent');
    void loadFileTab(tab.id);
    return () => {
      if (activeWorkbench() !== wb || tab.pinned) return;
      const owner = allGroups(wb.root).find((row) => row.tabs.includes(tab));
      if (owner) closeTabFor(owner.id, tab.id);
    };
  }

  function openFileFor(
    relativePath: string,
    requestedGroupId?: string,
    location?: FileLocation,
    mode: 'preview' | 'permanent' | 'split' = 'permanent',
    blankReceipt?: string,
  ) {
    const workbench = activeWorkbench();
    if (!model.workspace.path) {
      notifyToast('请先选择项目文件夹');
      return;
    }
    const groupId = requestedGroupId ?? workbench.activeGroupId;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const existing = group.tabs.find(
      (row) =>
        row.kind === 'file' && (!row.readOnly || (row.linked && row.markdownMode !== 'preview')) && row.path === relativePath,
    );
    const revealLocation = location ? { ...location } : undefined;
    if (mode !== 'split' && existing?.kind === 'file') {
      if (blankReceipt) existing.blankReceipt = blankReceipt;
      if (revealLocation) {
        existing.revealLocation = revealLocation;
        delete existing.editingChanges;
        if (isMarkdown(relativePath)) existing.markdownMode = 'source';
        if (structuredView(relativePath)) existing.structuredMode = 'source';
      } else if (existing.revealLocation) delete existing.revealLocation;
      if (mode === 'permanent') delete existing.preview;
      activateTabFor(groupId, existing.id, true);
      return;
    }
    const tab: FileTabState = {
      id: newId(),
      kind: 'file',
      title: relativePath.split('/').pop() || relativePath,
      color: null,
      pinned: false,
      path: relativePath,
      projectPath: model.workspace.path,
      editorScope: { workspace: fileScopeOf(model.workspace), identity: '' },
      content: '',
      ...(revealLocation ? { revealLocation } : {}),
      ...(blankReceipt ? { blankReceipt } : {}),
      ...(isMarkdown(relativePath) ? { markdownMode: revealLocation ? ('source' as const) : editorPreferences().markdown } : {}),
      ...(revealLocation && structuredView(relativePath) ? { structuredMode: 'source' as const } : {}),
      status: 'loading',
      error: '',
    };
    placeEditor(group, tab, mode);
    void loadFileTab(tab.id);
  }

  function finishBlank(tab: FileTabState, discard: boolean) {
    if (!tab.blankReceipt) return;
    const receipt = tab.blankReceipt;
    delete tab.blankReceipt;
    void AppService.finishBlankMarkdown(receipt, discard).then(
      () => {
        if (discard && model.workspace.path === tab.projectPath) {
          loadWorkspaceDetails(model.workspace);
          commit();
        }
      },
      (e) => notifyToast(errorText(e)),
    );
  }

  async function createMarkdown(scope: WorkspaceFileScope, template: string, groupId: string) {
    const key = model.activeKey;
    if (workspaceKey({ ...model.workspace, ...scope }) !== key || !findGroup(activeWorkbench().root, groupId)) return;
    const doc = await AppService.createMarkdown(fileScopeOf(scope), template);
    if (key !== model.activeKey || !findGroup(activeWorkbench().root, groupId)) {
      if (doc.receipt) await AppService.finishBlankMarkdown(doc.receipt, true);
      return;
    }
    openFileFor(doc.path, groupId, undefined, 'permanent', doc.receipt);
    loadWorkspaceDetails(model.workspace);
    commit();
  }

  function openMarkdownPreview(path: string, groupId?: string, sourceId?: string, split = false) {
    const wb = activeWorkbench();
    const group = findGroup(wb.root, groupId ?? wb.activeGroupId);
    if (!group || !isMarkdown(path)) return;
    const existing = group.tabs.find((t) => t.kind === 'file' && t.path === path && t.markdownMode === 'preview');
    const source = sourceId ?? group.tabs.find((t) => t.kind === 'file' && t.path === path && !t.readOnly)?.id;
    if (existing?.kind === 'file' && !split) {
      if (source) existing.markdownSource = source;
      activateTabFor(group.id, existing.id, true);
      return;
    }
    const tab: FileTabState = {
      id: newId(),
      kind: 'file',
      title: `预览 ${fileName(path)}`,
      path,
      projectPath: model.workspace.path,
      readOnly: true,
      markdownMode: 'preview',
      ...(source ? { markdownSource: source } : {}),
      status: 'loading',
      content: '',
      error: '',
    };
    placeEditor(group, tab, split ? 'split' : 'permanent');
    void loadFileTab(tab.id);
  }

  async function editWorkspaceItem(scope: WorkspaceFileScope, action: WorkspaceFileAction) {
    const key = model.activeKey;
    if (workspaceKey({ ...model.workspace, ...scope }) !== key || model.workspaceBusy) throw new Error('工作区已变更，请重试');
    const changesPath = action.kind === 'move' || action.kind === 'trash';
    const affected = (tab: WorkbenchTab): tab is FileTabState =>
      changesPath && tab.kind === 'file' && !tab.sessionLog && !tab.gitView && inFolder(tab.path, action.path);
    const entry = activeEntry();
    const tabs = allGroups(entry.workbench.root).flatMap((group) => group.tabs.filter(affected));
    if (tabs.some((t) => t.saving || t.reloading || t.moving)) throw new Error('请等文件操作结束后再试');
    if (action.kind === 'trash' && tabs.some(isDirtyFileTab)) {
      if (action.undoCreate) throw new Error('此项有未保存的编辑，无法撤销创建');
      action = { ...action };
      for (const tab of tabs.filter(isDirtyFileTab)) {
        if (key !== model.activeKey || model.workspaceBusy || findFileTab(tab.id) !== tab)
          throw new Error('工作区已变更，请重试');
        if (!(await saveFile(tab.id, undefined, { scope, action }))) throw new Error(tab.saveError || '保存失败，已取消删除');
      }
      const remaining = allGroups(entry.workbench.root).flatMap((group) => group.tabs.filter(affected));
      if (
        key !== model.activeKey ||
        model.workspaceBusy ||
        remaining.some((tab) => !tabs.includes(tab) || isDirtyFileTab(tab) || tab.moving || tab.saving || tab.reloading)
      )
        throw new Error('文件已变更，已取消删除');
    }
    for (const tab of tabs) {
      tab.moving = true;
      pendingDiskChecks.delete(tab);
    }
    if (tabs.length) commit();
    try {
      const result = await AppService.editWorkspaceItem(fileScopeOf(scope), action);
      if (result.cancelled) return result;
      if (changesPath) {
        for (const group of allGroups(entry.workbench.root)) {
          const closing = new Set<string>();
          for (const tab of group.tabs.filter(affected)) {
            finishBlank(tab, false);
            if (action.kind === 'trash') {
              if (!isDirtyFileTab(tab) && !tab.saving) closing.add(tab.id);
              continue;
            }
            tab.path = renamePath(tab.path, action.path, result.path);
            snapshotFile(tab, true);
            tab.title = (tab.markdownMode === 'preview' ? '预览 ' : '') + fileName(tab.path);
            if (!isMarkdown(tab.path) && tab.markdownMode !== 'preview') delete tab.markdownMode;
            if (tab.status !== 'ready') void loadFileTab(tab.id);
          }
          if (closing.size)
            updateGroupAfterClose(
              entry.workbench,
              group,
              group.tabs.filter((t) => !closing.has(t.id)),
              true,
            );
        }
        const previous = entry.workbench.lastClosed;
        if (previous?.kind === 'file' && !previous.gitView && inFolder(previous.path, action.path)) {
          if (action.kind === 'trash') delete entry.workbench.lastClosed;
          else previous.path = renamePath(previous.path, action.path, result.path);
        }
      }
      if (model.activeKey === key) loadWorkspaceDetails(model.workspace);
      return result;
    } finally {
      for (const tab of tabs) delete tab.moving;
      commit();
    }
  }

  function finishFileReveal(tabId: string, location: FileLocation) {
    const tab = findFileTab(tabId);
    if (tab?.revealLocation !== location) return;
    delete tab.revealLocation;
    commit();
  }

  function restoreIntoWorkbench(row: RecoveryRow) {
    const wb = activeWorkbench();
    const group = findGroup(wb.root, wb.activeGroupId);
    if (!group) throw new Error('工作区不可用');
    if (row.kind === 'commit') {
      if (wb.commitDraft && wb.commitDraft !== row.text) throw new Error('提交框已有其他内容，请先处理或复制草稿');
      wb.commitDraft = row.text;
      snapshots.bind(wb, row.revision);
      setSidebarVisibility('right', true);
      chooseRightTool('changes');
      commit();
      return;
    }
    if (row.kind === 'chat') {
      const tab = newChatTab(
        null,
        AGENT_ORDER.find((a) => a === row.agent),
      );
      tab.session.draft = row.text;
      tab.session.draftVersion++;
      tab.title = '找回的草稿';
      placeConversation(wb, group, tab);
      wb.rememberedEmpty = false;
      commit();
      return;
    }
    if (row.kind !== 'file') return;
    for (const g of allGroups(wb.root)) {
      const other = g.tabs.find((t) => t.kind === 'file' && t.path === row.object && !t.readOnly);
      if (other?.kind === 'file') {
        if (
          other.status !== 'ready' ||
          other.saving ||
          other.reloading ||
          other.moving ||
          other.documentPreview ||
          other.content !== row.base ||
          other.editorScope?.identity !== row.identity ||
          notebookBusy(other) ||
          (isDirtyFileTab(other) && other.draft !== row.text)
        )
          throw new Error('编辑器已有不同内容或正在使用，请保留当前内容并恢复副本');
        snapshots.bind(other, row.revision);
        other.draft = row.text;
        delete other.preview;
        activateTabFor(g.id, other.id, true);
        commit();
        return;
      }
    }
    const tab: FileTabState = {
      id: newId(),
      kind: 'file',
      title: fileName(row.object),
      path: row.object,
      projectPath: row.path,
      editorScope: { workspace: fileScopeOf(model.workspace), identity: row.identity },
      diskVersion: row.version ?? '',
      status: 'ready',
      error: '',
      content: row.base,
      draft: row.text,
    };
    snapshots.bind(tab, row.revision);
    placeEditor(group, tab, 'permanent');
  }

  async function loadFileTab(tabId: string) {
    const tab = findFileTab(tabId);
    if (!tab) return;
    if (!isMyGo()) {
      tab.status = 'error';
      tab.error = '浏览器仅供预览。请在桌面应用中打开本地文件。';
      commit();
      return;
    }
    const requested = tab.path;
    try {
      const document = await readDocument(tab.projectPath, tab.path, '');
      const current = findFileTab(tabId);
      if (!current || current.path !== requested) return;
      if (document.linked && current.previewOnly) throw new Error('无法预览已替换为链接的文件');
      if (document.linked) {
        current.linked = true;
        current.readOnly = true;
      }
      if (document.kind === 'text' && !current.previewOnly) {
        if (current.editorScope) current.editorScope.identity = document.identity ?? '';
        current.diskVersion = document.version;
        current.content = document.content;
        delete current.documentPreview;
      } else {
        current.content = '';
        current.documentPreview = document;
      }
      current.status = 'ready';
      current.error = '';
      commit();
    } catch (e) {
      const current = findFileTab(tabId);
      if (!current || current.path !== requested) return;
      current.status = 'error';
      current.error = errorText(e);
      commit();
    }
  }

  const pendingDiskChecks = new WeakMap<FileTabState, object>();
  const pendingFileReloads = new WeakMap<FileTabState, object>();

  async function checkFileOnDisk(tabId: string, signal: AbortSignal) {
    const tab = findFileTab(tabId);
    if (
      signal.aborted ||
      tab?.status !== 'ready' ||
      (tab.readOnly && !tab.previewOnly && tab.markdownMode !== 'preview') ||
      tab.moving ||
      tab.saving ||
      tab.reloading ||
      !isMyGo()
    )
      return;
    const check = {};
    pendingDiskChecks.set(tab, check);
    const isCurrent = () => !signal.aborted && pendingDiskChecks.get(tab) === check && findFileTab(tabId) === tab;
    let disk: string, version: string;
    try {
      const document = await readDocument(tab.projectPath, tab.path, tab.documentPreview?.version ?? '', signal);
      if (!isCurrent()) return;
      if (document.linked && tab.previewOnly) throw new Error('无法预览已替换为链接的文件');
      if (document.kind === 'unchanged') {
        if (tab.diskChange) {
          delete tab.diskChange;
          commit();
        }
        return;
      }
      if (document.kind !== 'text' || tab.previewOnly) {
        // Never replace an in-progress edit with binary data or a truncated view.
        if (isDirtyFileTab(tab)) throw new Error('磁盘文件已不再是可编辑的文本');
        tab.documentPreview = document;
        tab.content = '';
        delete tab.savedVersion;
        delete tab.draft;
        delete tab.diskChange;
        delete tab.editingChanges;
        commit();
        return;
      }
      if (tab.editorScope && tab.editorScope.identity !== (document.identity ?? ''))
        throw new Error('工作树已被替换，请重新打开文件');
      version = document.version;
      disk = document.content;
    } catch (e) {
      if (!isCurrent()) return;
      const message = errorText(e);
      if (tab.savedVersion && !tab.diskChange && message.includes('文件不存在')) {
        const matches = await AppService.listWorkspaceDirectory
          .with({ signal })(tab.projectPath, fileParent(tab.path))
          .then(
            (entries) => entries.filter((row) => row.version === tab.savedVersion && !row.directory && !row.symlink),
            () => [],
          );
        if (!isCurrent()) return;
        const found = matches[0];
        if (found && found.path !== tab.path && matches.length === 1) {
          const before = tab.path;
          shellActions.followFileRename(tab.projectPath, before, found.path);
          if (tab.path !== before) return;
        }
      }
      if (tab.diskChange?.kind !== 'unavailable' || tab.diskChange.message !== message) {
        tab.diskChange = { kind: 'unavailable', message };
        commit();
      }
      return;
    }
    if (!isCurrent()) return;
    if (disk !== tab.content) delete tab.savedVersion;
    // Recheck the live draft after I/O: edits can begin while the read is pending.
    if (disk !== tab.content && isDirtyFileTab(tab) && tab.draft !== disk) {
      if (tab.diskChange?.kind !== 'changed' || tab.diskChange.content !== disk) {
        tab.diskChange = { kind: 'changed', content: disk };
        commit();
      }
      return;
    }
    if (disk === tab.content && version === tab.diskVersion && !tab.diskChange && !tab.documentPreview) return;
    delete tab.documentPreview;
    tab.content = disk;
    tab.diskVersion = version;
    if (tab.draft === disk) {
      delete tab.draft;
      snapshots.clear(tab);
    }
    delete tab.diskChange;
    commit();
  }

  async function resolveFileFromDisk(tabId: string, keep?: { reviewedDisk: string }): Promise<boolean> {
    const tab = findFileTab(tabId);
    if (tab?.status !== 'ready' || tab.readOnly || tab.documentPreview || tab.moving || tab.saving || tab.reloading || !isMyGo())
      return false;
    const { content: baseline, diskVersion, draft } = tab;
    if (draft === undefined || draft === baseline) return false;
    const reload = {};
    const isCurrent = () => pendingFileReloads.get(tab) === reload && findFileTab(tabId) === tab;
    pendingDiskChecks.delete(tab);
    pendingFileReloads.set(tab, reload);
    tab.reloading = keep ? 'keep' : 'reload';
    delete tab.saveError;
    commit();
    try {
      const document = await readDocument(tab.projectPath, tab.path, '');
      if (!isCurrent()) return false;
      if (document.kind !== 'text' || document.linked) throw new Error('磁盘文件已不再是可编辑的文本');
      if (tab.editorScope && tab.editorScope.identity !== (document.identity ?? ''))
        throw new Error('工作树已被替换，请重新打开文件');
      const disk = document.content;
      if (keep) {
        // Only accept a version the user reviewed. A later ordinary save still checks it on disk.
        if (disk !== keep.reviewedDisk) {
          if (disk !== baseline) tab.diskChange = { kind: 'changed', content: disk };
          else delete tab.diskChange;
          tab.saveError = '磁盘文件再次变更；请关闭后重新比较。未保存的编辑已保留。';
          return false;
        }
        tab.content = disk;
        tab.diskVersion = document.version;
        if (draft === disk) delete tab.draft;
        delete tab.diskChange;
        setToastInternal('已保留编辑，未写入磁盘');
        return true;
      }
      tab.content = disk;
      tab.diskVersion = document.version;
      delete tab.draft;
      delete tab.diskChange;
      delete tab.saveError;
      const expiresAt = Date.now() + FILE_RELOAD_UNDO_MS;
      setToastInternal(`已从磁盘重载「${tab.title}」`, {
        tabId,
        run: () => {
          if (Date.now() >= expiresAt || tab.saving || tab.reloading || isDirtyFileTab(tab)) return;
          if (findFileTab(tabId) !== tab) return;
          pendingDiskChecks.delete(tab);
          if (tab.content === draft) return;
          const latest = tab.content;
          // Restore the old save baseline as well as the draft; undo is not permission to overwrite disk.
          tab.content = baseline;
          if (diskVersion === undefined) delete tab.diskVersion;
          else tab.diskVersion = diskVersion;
          tab.draft = draft;
          snapshotFile(tab, true);
          if (tab.diskChange?.kind !== 'unavailable') {
            if (latest !== baseline) tab.diskChange = { kind: 'changed', content: latest };
            else delete tab.diskChange;
          }
        },
      });
      return true;
    } catch (e) {
      if (isCurrent()) {
        const message = errorText(e);
        tab.diskChange = { kind: 'unavailable', message };
        const failure = `${keep ? '保留编辑失败' : '重载失败'}：${message}。未保存的编辑已保留。`;
        if (keep) tab.saveError = failure;
        else setToastInternal(failure);
      }
      return false;
    } finally {
      pendingFileReloads.delete(tab);
      snapshotFile(tab, true);
      delete tab.reloading;
      commit();
    }
  }

  function editFile(tabId: string, text: string, preserveBytes = false, output = false) {
    const tab = findFileTab(tabId);
    if (!tab || tab.status !== 'ready' || tab.readOnly || tab.documentPreview || tab.moving || (tab.saving && !output)) return;
    finishBlank(tab, false);
    pendingFileReloads.delete(tab);
    if (toastUndo?.tabId === tabId) clearToast();
    delete tab.preview;
    tab.draft = preserveBytes ? text : diskText(tab.content, text, editorPreferences().endOfLine, windowsHost);
    if (!tab.saving && tab.draft === tab.content) delete tab.draft;
    snapshotFile(tab, output);
    delete tab.saveError;
    commit();
  }

  async function saveFile(
    tabId: string,
    resolution?: { disk: string; draft: string },
    trash?: { scope: WorkspaceFileScope; action: WorkspaceFileAction },
  ): Promise<boolean> {
    const tab = findFileTab(tabId);
    if (tab?.status !== 'ready' || tab.readOnly || tab.documentPreview || tab.moving || tab.saving || tab.reloading || !isMyGo())
      return false;
    finishBlank(tab, false);
    const { content: baseline, draft } = tab;
    if (resolution && (draft !== resolution.draft || draft === baseline)) return false;
    if (draft === undefined || draft === baseline) return true;
    const prefs = editorPreferences();
    const text =
      prefs.finalNewline && (tab.editingChanges || tab.markdownMode !== 'rich')
        ? withFinalNewline(draft, prefs.endOfLine, windowsHost)
        : draft;
    const expected = resolution?.disk ?? baseline;
    pendingDiskChecks.delete(tab);
    tab.saving = true;
    delete tab.saveError;
    commit();
    try {
      if (trash) {
        trash.action.version = await AppService.saveWorkspaceDraftBeforeTrash(
          fileScopeOf(trash.scope),
          trash.action,
          tab.path,
          expected,
          text,
        );
        if (tab.path === trash.action.path) tab.savedVersion = trash.action.version;
        else delete tab.savedVersion;
      } else {
        if (!tab.editorScope) throw new Error('无法核实工作区，请保留草稿并重新打开文件');
        tab.savedVersion = await AppService.saveEditorText(tab.editorScope, tab.path, expected, text);
      }
      tab.diskVersion = tab.savedVersion ?? '';
      tab.content = text;
      if (tab.draft === draft || tab.draft === text) delete tab.draft;
      snapshotFile(tab, true);
      delete tab.diskChange;
      return true;
    } catch (e) {
      tab.saveError = errorText(e);
      return false;
    } finally {
      delete tab.saving;
      commit();
    }
  }

  async function resolveDirtyFileClose(choice: 'save' | 'discard' | 'cancel') {
    const request = model.dirtyFileClose;
    if (!request || findFileTab(request.tabId)?.saving) return;
    if (choice === 'save' && !(await saveFile(request.tabId))) return;
    if (model.dirtyFileClose !== request) return;
    // A new edit during the asynchronous save still needs confirmation.
    const tab = findFileTab(request.tabId);
    if (choice === 'save' && tab && isDirtyFileTab(tab)) return;
    model.dirtyFileClose = null;
    if (choice !== 'cancel') {
      closeTabFor(request.groupId, request.tabId, true, choice === 'discard');
      advanceDirtyFileClose(request.groupId, request.remaining);
    }
    commit();
  }

  function retryOpenFileFor(tabId: string) {
    const tab = findFileTab(tabId);
    if (tab?.sessionLog) {
      void refreshSessionLog(tabId);
      return;
    }
    if (!tab) return;
    tab.status = 'loading';
    tab.error = '';
    commit();
    void loadFileTab(tabId);
  }

  function applyWorkspaceSnapshot(raw: Workspace) {
    if (!raw.path) return;
    const workspace = normalizeWorkspace(raw);
    const current = activeEntry();
    current.workspace = workspace;
    model.workspace = workspace;
  }

  async function mutateGit(
    run: (path: string) => Promise<Workspace>,
    onSuccess?: () => void,
    onError?: (reason: string) => void,
  ): Promise<boolean> {
    if (!isMyGo() || !model.workspace.path || model.workspaceBusy || model.workspaceDetailsBusy || model.gitBusy) return false;
    const key = model.activeKey;
    const path = model.workspace.path;
    lastDetails = undefined;
    model.gitBusy = true;
    commit();
    try {
      const updated = await run(path);
      if (key !== model.activeKey || updated.path !== path) return false;
      applyWorkspaceSnapshot(updated);
      onSuccess?.();
      return true;
    } catch (e) {
      if (key === model.activeKey && onError) onError(errorText(e));
      else notifyToast(errorText(e));
      return false;
    } finally {
      model.gitBusy = false;
      commit();
    }
  }

  // A checkout (or a commit while detached) can change the workbench key.
  // Apply the full selection before restoring the graph on the new branch.
  async function runCommitAction(run: (path: string) => Promise<GitActionResult>, graph: boolean) {
    const key = model.activeKey;
    const { path } = model.workspace;
    if (!isMyGo() || !path || model.workspaceBusy || model.workspaceDetailsBusy || model.gitBusy || workspaceHasActivity())
      return false;
    lastDetails = undefined;
    model.gitBusy = true;
    commit();
    try {
      const { workspace, outcome, message } = await run(path);
      if (key !== model.activeKey || workspace.path !== path) return false;
      applyWorkspaceSelection(normalizeWorkspace(workspace));
      if (graph && key !== model.activeKey) openGitView({ kind: 'graph' });
      if (outcome === 'conflicted') {
        setSidebarVisibility('right', true);
        chooseRightTool('changes');
      }
      if (message) setToastInternal(message);
      return outcome !== 'refused';
    } catch (e) {
      notifyToast(errorText(e));
      return false;
    } finally {
      model.gitBusy = false;
      commit();
    }
  }

  function runGraphAnalysis(path: string, groupId: string, prompt: string) {
    if (!prompt || !path || path !== model.workspace.path || model.workspaceBusy) return;
    if (!model.available.length) {
      notifyToast('没有可用于分析 Git 历史的智能体');
      return;
    }
    const tab = createTabFor(groupId, defaultPreferredAgent());
    if (!tab) return;
    // Enforce read-only Git analysis even when regular chats allow edits.
    tab.session.interactionMode = 'plan';
    void submitFor({ groupId: activeWorkbench().activeGroupId, tabId: tab.id, session: tab.session }, prompt, false, false);
  }

  async function stageChange(relativePath: string, stage: boolean, reviewVersion: string) {
    if (!(await mutateGit((path) => AppService.stageChange(path, relativePath, stage, reviewVersion)))) void refreshWorkspace();
  }

  async function stageAllChanges(stage: boolean, changes: Workspace['changes']) {
    if (!(await mutateGit((path) => AppService.stageAllChanges(path, stage, stageEntries(changes, stage)))))
      void refreshWorkspace();
  }

  async function stageSelectedChanges(changes: Workspace['changes'], stage: boolean) {
    const ok = await mutateGit((path) => AppService.stageSelectedChanges(path, stageEntries(changes, stage), stage));
    if (!ok) void refreshWorkspace();
    return ok;
  }

  function startGitRecovery(
    context: RecoveryContext,
    groupId: string,
    agent: AgentId,
    selection: AgentSelection,
    prompt: string,
  ) {
    if (
      !currentRecovery(model.workspace, context) ||
      model.workspaceBusy ||
      model.workspaceDetailsBusy ||
      model.gitBusy ||
      workspaceHasActivity() ||
      model.catalogBusy ||
      !model.available.includes(agent) ||
      !prompt.trim() ||
      !model.catalog[agent].some((row) => row.value === selection.model)
    )
      return false;
    const wb = activeWorkbench();
    if (
      wb.activeGroupId !== groupId ||
      (context.action === 'fixCommitFailure' && wb.commitFailure?.indexVersion !== context.target.indexVersion)
    )
      return false;
    const tab = createTabFor(groupId, agent);
    if (!tab) return false;
    tab.session.selections[agent] = selectModel(model.catalog[agent], selection);
    void submitFor({ groupId: activeWorkbench().activeGroupId, tabId: tab.id, session: tab.session }, prompt, false, false);
    return true;
  }

  async function runGitRemote(request?: GitRemoteRequest) {
    const wb = activeWorkbench();
    const { changes, indexVersion = '', branch } = model.workspace;
    if (request && request.branch !== branch) return false;
    let outcome: GitRemoteResult | undefined;
    const applied = await mutateGit(
      async (path) => {
        delete wb.remoteFailure;
        if (!request) return AppService.fetchGitRefs(path);
        if (request.message) {
          checkedCommitVersion(changes, request.indexVersion);
          delete wb.commitFailure;
        }
        outcome = await AppService.runGitRemote(path, request);
        return outcome.workspace;
      },
      () => {
        if (!outcome) return;
        if (outcome.committed && wb.commitDraft === request?.message) updateCommit(wb, '', '');
        if (outcome.failure) {
          const error = cleanDiagnostic(outcome.failure);
          if (outcome.stage === 'commit' && request?.message) {
            wb.commitFailure = {
              message: request.message,
              indexVersion,
              entries: changes.filter((entry) => entry.staged),
              error,
            };
          } else {
            wb.remoteFailure = (outcome.committed ? '更改已提交。' : '') + (outcome.stage === 'push' ? '推送失败。' : '') + error;
          }
        }
        if (outcome.workspace.operation) {
          setSidebarVisibility('right', true);
          chooseRightTool('changes');
        }
      },
      (reason) => {
        wb.remoteFailure = cleanDiagnostic(reason);
      },
    );
    // A command can fail after successfully committing, fetching or starting a
    // rebase. The returned workspace is authoritative even in those cases.
    return applied && !outcome?.failure;
  }

  async function commitChanges(message: string, reviewed: Workspace) {
    if (model.workspace.path !== reviewed.path) return false;
    const wb = activeWorkbench();
    const { changes, indexVersion = '' } = reviewed;
    const ok = await mutateGit(
      (path) => {
        delete wb.commitFailure;
        delete wb.remoteFailure;
        return AppService.commitChanges(path, message, checkedCommitVersion(changes, indexVersion));
      },
      () => {
        if (wb.commitDraft === message) updateCommit(wb, '', '');
        setToastInternal('已提交更改');
      },
      (reason) => {
        wb.commitFailure = {
          message,
          indexVersion,
          entries: changes.filter((entry) => entry.staged),
          error: cleanDiagnostic(reason) || '提交失败',
        };
      },
    );
    if (!ok) void refreshWorkspace();
    return ok;
  }

  const trashedSessionLogs = new Set<string>();
  const sessionLogKey = (record: SessionRecord) => JSON.stringify([record.agent, record.id, record.filePath, record.updatedAt]);

  let historyScan: { depth: VaultDepth; controller: AbortController } | undefined;
  async function refreshSessionHistory(depth?: VaultDepth, force = false, startup = false) {
    let preferredDepth: VaultDepth = 250;
    try {
      preferredDepth = normalizeVaultView(JSON.parse(window.localStorage.getItem(VAULT_VIEW_KEY) ?? 'null')).depth;
    } catch {
      /* Use the default. */
    }
    const requestedDepth = depth ?? preferredDepth;
    if (!force && historyScan?.depth === requestedDepth) return;
    historyScan?.controller.abort();
    const controller = new AbortController();
    const scan = { depth: requestedDepth, controller };
    historyScan = scan;
    model.sessionHistoryDepth = requestedDepth;
    model.sessionHistoryBusy = true;
    model.sessionHistoryError = false;
    commit();
    try {
      if (isMyGo()) {
        const applyRecords = (rows: SessionRecord[]) => {
          model.sessionHistory = Array.isArray(rows)
            ? rows.filter(
                (record) => AGENT_ORDER.some((id) => id === record.agent) && !trashedSessionLogs.has(sessionLogKey(record)),
              )
            : [];
        };
        if (startup && !isRemote && !model.sessionHistory.length) {
          const cached = await AppService.cachedSessionHistory
            .with({ signal: controller.signal })(requestedDepth)
            .catch(() => []);
          if (historyScan !== scan) return;
          if (cached?.length) {
            applyRecords(cached);
            commit();
          }
        }
        const records = await AppService.sessionHistoryDepth.with({ signal: controller.signal })(requestedDepth);
        if (historyScan !== scan) return;
        applyRecords(records);
      }
      model.sessionHistoryUpdatedAt = Date.now();
    } catch (error) {
      if (historyScan === scan) model.sessionHistoryError = true;
      if (historyScan === scan) notifyToast(`刷新会话历史失败：${errorText(error)}`);
    } finally {
      if (historyScan === scan) {
        historyScan = undefined;
        model.sessionHistoryBusy = false;
        commit();
      }
    }
  }

  async function trashSessionRecord(record: SessionRecord) {
    if (anyActivity()) throw new Error('请先停止正在运行或排队中的对话');
    await AppService.trashSessionLog(record.agent, record.id, record.filePath, record.updatedAt);
    const key = sessionLogKey(record);
    trashedSessionLogs.add(key);
    model.sessionHistory = model.sessionHistory.filter((row) => sessionLogKey(row) !== key);
    commit();
    void refreshSessionHistory();
  }

  function handOffSessionRecord(
    record: SessionRecord,
    groupId: string,
    agent: AgentId,
    prompt: string,
    selection: AgentSelection,
    surface: 'chat' | 'terminal',
  ) {
    const workbench = activeWorkbench();
    const group = findGroup(workbench.root, groupId);
    const modelChoice = model.catalog[agent].find((choice) => choice.value === selection.model);
    if (!group || !prompt.trim() || !modelChoice) throw new Error('工作区或可用模型已变化，请重新选择');
    if (agent === 'antigravity') prompt = antigravityContext(prompt);
    if (surface === 'terminal') {
      if (!isMyGo() || !model.workspace.path) throw new Error('在桌面端选择本地工作区后才能交接到终端');
      shellActions.openTerminalTab({
        groupId,
        agent,
        model: selection.model,
        handoff: { prompt, effort: selection.effort ?? '', fast: selection.fastMode ?? false },
      });
      return;
    }
    const tab = newChatTab(activeChatSessionFor(groupId, workbench), agent);
    tab.session.selections[agent] = selectModel(model.catalog[agent], selection);
    tab.title = `${vaultTabTitle(record.title)} → ${AGENT_NAMES[agent]}`;
    placeConversation(workbench, group, tab);
    commit();
    void submitFor({ groupId: activeWorkbench().activeGroupId, tabId: tab.id, session: tab.session }, prompt, false, false);
  }

  // A preview is not a transcript. Search must wait for the same detail load
  // even if it reuses a tab that the Vault has just opened in another split.
  const replayLoads = new WeakMap<SessionState, { version: string; ready: Promise<ReplayLoad> }>();
  const changedDuringReplay = new WeakSet<SessionState>();
  async function openSessionRecord(
    record: SessionRecord,
    requestedGroupId?: string,
    mode: ReplayMode = 'preview',
    replaceTabId?: string,
  ) {
    const forceNew = mode === 'new';
    const search = mode === 'search';
    const resume = mode === 'resume' ? vaultCodexResume(record, model.workspace.path) : null;
    if (mode === 'resume' && !resume) {
      notifyToast('请在原工作区恢复 Codex 会话');
      return;
    }
    if (record.id.startsWith('live:')) {
      const targetTabId = record.id.slice('live:'.length);
      const locate = (workbench: Workbench) =>
        allGroups(workbench.root).find((group) => group.tabs.some((tab) => tab.id === targetTabId));
      const target = Object.entries(model.entries).find(([, entry]) => locate(entry.workbench));
      if (!target) {
        notifyToast('原窗格已关闭');
        return;
      }
      const [key, entry] = target;
      if (
        key !== model.activeKey &&
        (model.workspace.path === entry.workspace.path || !(await openProject(entry.workspace.path)) || model.activeKey !== key)
      ) {
        notifyToast('请先切换到原会话的工作区和分支');
        return;
      }
      const activeGroup = locate(activeWorkbench());
      if (activeGroup) activateTabFor(activeGroup.id, targetTabId);
      return;
    }
    const workbench = activeWorkbench();
    const groupId = requestedGroupId ?? workbench.activeGroupId;
    const group = findGroup(workbench.root, groupId);
    if (!group) return;
    const version = sessionLogKey(record);
    if (!forceNew) {
      const groups = requestedGroupId ? [group] : allGroups(workbench.root);
      if (search) groups.sort((a, b) => Number(b === group) - Number(a === group));
      for (const existingGroup of groups) {
        const existing = existingGroup.tabs.find(
          (tab) =>
            tab.kind === 'chat' &&
            tab.session.sourceSessionId === record.id &&
            (search || tab.session.codexResume?.filePath === resume?.filePath) &&
            (!search || replayLoads.get(tab.session)?.version === version),
        );
        if (existing?.kind === 'chat') {
          activateTabFor(existingGroup.id, existing.id);
          return {
            groupId: existingGroup.id,
            tabId: existing.id,
            ready: replayLoads.get(existing.session)?.ready ?? Promise.resolve<ReplayLoad>('failed'),
          };
        }
      }
    }
    const preferredAgent = AGENT_ORDER.find((id) => id === record.agent) ?? defaultPreferredAgent();
    const tab = newChatTab(activeChatSessionFor(groupId, workbench), preferredAgent);
    const restoreSelection = (source: { model: string; effort?: string }) => {
      const models = model.catalog[preferredAgent];
      const selected =
        models.find((m) => m.value === source.model) ??
        models.find((m) => m.value.endsWith(`/${source.model}`) || source.model.endsWith(`/${m.value}`));
      if (!selected && (models.length || !source.model || !model.catalogBusy)) return;
      const selection = {
        ...tab.session.selections[preferredAgent],
        model: selected?.value ?? source.model,
        ...(source.effort ? { effort: source.effort } : {}),
      };
      // History can finish before the CLI catalog. normalizeSessionModels will validate it on arrival.
      tab.session.selections[preferredAgent] = selected ? selectModel(models, selection) : selection;
    };
    restoreSelection(record);
    tab.title = vaultTabTitle(record.title);
    tab.session.sourceSessionId = record.id;
    tab.session.codexResume = resume;
    const messages = vaultMessages(record);
    if (messages.length) {
      tab.session.messages = messages.map((msg, index) => ({
        id: `${record.id}:${index}`,
        role: msg.role === 'user' ? 'user' : 'assistant',
        agent: preferredAgent,
        markdown: msg.text,
        sourceWorkspacePath: record.projectPath,
        timestamp: record.updatedAt || Date.now(),
      }));
    }
    const preview = tab.session.messages;
    tab.session.loadingHistory = isMyGo() && !!record.filePath;
    let placedGroupId = groupId;
    if (replaceTabId) {
      const original = group.tabs.find((row) => row.id === replaceTabId);
      if (original?.kind !== 'chat' || group.activeTabId !== original.id) return;
      tab.id = original.id;
      if (original.pinned) tab.pinned = true;
      tab.color = original.color ?? null;
      const tabs = group.tabs.map((row) => (row === original ? tab : row));
      workbench.root = mapGroupNode(workbench.root, groupId, () => selectGroupTab(group, tabs, tab.id));
      workbench.activeGroupId = groupId;
    } else {
      placedGroupId = placeConversation(workbench, group, tab);
    }
    commit();

    if (tab.session.loadingHistory) {
      const ready = AppService.sessionDetail(record.filePath, record.agent)
        .then((detail): ReplayLoad => {
          if (detail.id !== record.id || detail.agent !== record.agent || detail.filePath !== record.filePath) return 'changed';
          // Vault may open a newer snapshot; indexed positions must never be
          // applied to it, even if Search joined that Vault load mid-flight.
          const changed = detail.updatedAt !== record.updatedAt;
          if (search && changed) return 'changed';
          if (!detail.messages?.length) return 'failed';
          let changeTurn = detail.changeOffset ?? 0;
          const mapped: ChatMessage[] = detail.messages.map((msg, idx) => {
            if (msg.role === 'user') changeTurn++;
            const blocks = (msg.blocks ?? [])
              .map((blk) => {
                if (blk.kind === 'reasoning' && blk.text) {
                  return { kind: 'reasoning' as const, text: blk.text };
                }
                if (blk.kind === 'tool-run' && blk.toolLines && blk.toolLines.length > 0) {
                  const lines = blk.toolLines.map((line) => ({
                    kind: (line.kind === 'read' || line.kind === 'edit' || line.kind === 'run' ? line.kind : 'search') as
                      'read' | 'edit' | 'run' | 'search',
                    label: line.label,
                    ...(line.detail ? { detail: line.detail } : {}),
                    ...(line.command ? { command: line.command } : {}),
                    ...(line.output ? { output: line.output } : {}),
                    ...(line.filePath ? { filePath: line.filePath } : {}),
                    ...(line.isError ? { isError: true } : {}),
                    ...(line.images?.length ? { images: line.images } : {}),
                  }));
                  return {
                    kind: 'tool-run' as const,
                    run: { title: `${lines.length} 个工具`, lines },
                  };
                }
                if (blk.kind === 'text' && blk.text) {
                  return { kind: 'text' as const, text: blk.text };
                }
                return null;
              })
              .filter((item): item is NonNullable<typeof item> => item !== null);
            const allToolLines = (msg.toolLines ?? []).map((line) => ({
              kind: (line.kind === 'read' || line.kind === 'edit' || line.kind === 'run' ? line.kind : 'search') as
                'read' | 'edit' | 'run' | 'search',
              label: line.label,
              ...(line.detail ? { detail: line.detail } : {}),
              ...(line.command ? { command: line.command } : {}),
              ...(line.output ? { output: line.output } : {}),
              ...(line.filePath ? { filePath: line.filePath } : {}),
              ...(line.isError ? { isError: true } : {}),
              ...(line.images?.length ? { images: line.images } : {}),
            }));
            const userImages =
              msg.role === 'user' && msg.images?.length
                ? msg.images.map((dataUrl, imgIdx) => ({
                    id: `${detail.id}:${msg.id || idx}:img:${imgIdx}`,
                    name: `图片 ${imgIdx + 1}`,
                    dataUrl,
                    kind: 'image' as const,
                  }))
                : undefined;
            return {
              id: `${detail.id}:${msg.id || idx}`,
              ...(changeTurn > 0 ? { changeTurn } : {}),
              role: msg.role === 'user' ? 'user' : 'assistant',
              agent: preferredAgent,
              markdown: msg.markdown,
              sourceWorkspacePath: detail.projectPath || record.projectPath,
              ...(userImages ? { images: userImages } : {}),
              ...(msg.reasoning ? { reasoning: msg.reasoning } : {}),
              ...(allToolLines.length > 0 ? { toolRun: { title: `${allToolLines.length} 个工具`, lines: allToolLines } } : {}),
              ...(blocks.length > 0 ? { blocks } : {}),
              ...(msg.model ? { model: msg.model } : {}),
              ...(msg.workedSeconds !== undefined ? { workedSeconds: msg.workedSeconds } : {}),
              timestamp: msg.timestamp || record.updatedAt || Date.now(),
            };
          });
          for (const entry of Object.values(model.entries)) {
            for (const g of allGroups(entry.workbench.root)) {
              const found = g.tabs.find((t) => t.kind === 'chat' && t.session === tab.session);
              if (found && found.kind === 'chat') {
                const { session } = found;
                const extra = session.messages.slice(preview.length);
                if (
                  session.sourceSessionId !== record.id ||
                  session.isWorking ||
                  preview.some((message, index) => session.messages[index] !== message) ||
                  extra.some((message) => message.kind !== 'harness-switch')
                )
                  return 'failed';
                session.changeId = detail.changeConversationId || detail.id;
                session.changeTurn = Math.max(changeTurn, detail.changeTurn ?? 0);
                session.messages = [...mapped, ...extra];
                if (detail.title) {
                  found.title = vaultTabTitle(detail.title);
                }
                // A choice made while the log was loading belongs to the user.
                if (!changedDuringReplay.has(session)) {
                  restoreSelection(detail);
                  if (detail.usage) session.usage = detail.usage;
                }
                return changed ? 'changed' : 'ready';
              }
            }
          }
          return 'failed';
        })
        .catch((): ReplayLoad => 'failed');
      replayLoads.set(tab.session, { version, ready });
      void ready.then((loaded) => {
        if (loaded !== 'ready') replayLoads.delete(tab.session);
        if (!tab.session.loadingHistory) return;
        tab.session.loadingHistory = false;
        if (!search && (loaded === 'failed' || tab.session.messages === preview)) {
          tab.session.codexResume = null;
          appendNotice(tab.session, { kind: 'info', text: '无法读取完整会话，继续发送将使用当前预览开启独立对话。' });
        }
        commit();
      });
      return { groupId: placedGroupId, tabId: tab.id, ready };
    }
    return undefined;
  }

  function findNavTarget(direction: -1 | 1) {
    const native = isMyGo();
    const registered = new Set(model.workspace.recent.map((project) => project.path));
    for (let index = navIndex + direction; index >= 0 && index < navHistory.length; index += direction) {
      const entry = navHistory[index];
      if (!entry) continue;
      if ('plugin' in entry) {
        if (entry.plugin.scope.project === model.workspace.path && resolvePluginPage(getPlugins(), entry.plugin))
          return { index, entry, workspace: model.workspace };
        continue;
      }
      if ('automation' in entry) return { index, entry, workspace: model.workspace };
      const target = model.entries[entry.workspaceKey];
      if (!target) continue;
      if (entry.workspaceKey !== model.activeKey && native) {
        // One folder cannot show two different HEADs. History is navigation,
        // not an implicit Git checkout, and cannot resurrect removed projects.
        if (target.workspace.path === model.workspace.path || !registered.has(target.workspace.path)) continue;
      }
      const group = findGroup(target.workbench.root, entry.groupId);
      if (entry.tabId === null && rootState(target.workspace.path, target.workbench.root) !== 'workspace')
        return { index, entry, workspace: target.workspace };
      if (entry.tabId && group?.tabs.some((tab) => tab.id === entry.tabId)) return { index, entry, workspace: target.workspace };
    }
    return null;
  }

  function restoreNavTab(index: number, entry: TabEntry) {
    // A tab or its history item may have been closed while Go was confirming.
    if (entry.workspaceKey !== model.activeKey || navHistory[index] !== entry) return;
    const workbench = activeWorkbench();
    if (entry.tabId === null && rootState(model.workspace.path, workbench.root) !== 'workspace') {
      model.automationPage = null;
      model.pluginPage = null;
      navIndex = index;
      return;
    }
    const group = findGroup(workbench.root, entry.groupId);
    const requested = group?.tabs.find((tab) => tab.id === entry.tabId);
    if (!group || !requested) return;
    model.automationPage = null;
    model.pluginPage = null;
    if (workbench.root.kind === 'group' && !workbench.root.group.tabs.length) {
      workbench.root = { kind: 'group', group: selectGroupTab(group, [requested], requested.id) };
    } else {
      workbench.root = mapGroupNode(workbench.root, group.id, () => selectGroupTab(group, group.tabs, requested.id));
    }
    workbench.activeGroupId = group.id;
    if (expandedGroupId !== group.id) expandedGroupId = null;
    navIndex = index;
  }

  function navigateHistory(direction: -1 | 1) {
    if (model.workspaceBusy || model.gitBusy) return;
    const target = findNavTarget(direction);
    if (!target) return;
    const { index, entry, workspace } = target;
    if ('automation' in entry || 'plugin' in entry) {
      navIndex = index;
      model.pluginPage = 'plugin' in entry ? entry.plugin : null;
      model.automationPage = 'automation' in entry ? { ...entry.automation } : null;
      commit();
      return;
    }
    if (entry.workspaceKey !== model.activeKey && isMyGo()) {
      // Commit the tab only after Go confirms the workspace/ref and starts
      // loading its details. The history index stays put on failure.
      void changeWorkspace(
        () => AppService.selectWorkspaceAtRef(workspace.path, workspace.branch, workspace.detached),
        false,
        () => restoreNavTab(index, entry),
      );
      return;
    }
    applyingNav = true;
    try {
      if (entry.workspaceKey !== model.activeKey) applyWorkspaceSelection(workspace);
      restoreNavTab(index, entry);
      commit();
    } finally {
      applyingNav = false;
    }
  }

  // Every dirty recipe registers the same discard-all decision. Saving one
  // card must not remove the guard owned by another unsaved card.
  const settingsLeaveGuards = new Set<() => Promise<boolean>>();
  let pageCloseGuard: { page: PluginPageTarget | null; ask: () => Promise<boolean> } | undefined;
  const currentSettingsGuard = () => (model.settingsOpen ? settingsLeaveGuards.values().next().value : undefined);
  function leaveSettings(navigate: () => void) {
    const ask = currentSettingsGuard();
    if (ask) {
      void ask().then((allowed) => {
        if (allowed) navigate();
      });
    } else navigate();
  }
  function clearOrchestrationDraft(seed: WorkerSeed) {
    const session = seed.sourceTab ? findChatTabById(seed.sourceTab)?.session : null;
    if (!session || !seed.originalDraft || seed.originalDraft !== session.draft) return;
    session.draft = '';
    session.pickedSkills = [];
    session.draftVersion++;
    saveWorkspaceDraft(session, '');
  }
  function chooseRightTool(tab: RightSidebarTab) {
    selectPanel('');
    model.rightSidebarTab = tab;
  }
  function chooseLeftView(view: LeftSidebarView) {
    model.sidebarBody = 'workspaces';
    model.leftSidebarView = view;
  }
  function explorerVisible(layout: Pick<ShellState, 'sidebarBody' | 'sidebarOpen' | 'leftSidebarView'>) {
    return layout.sidebarOpen && layout.sidebarBody === 'workspaces' && layout.leftSidebarView === 'files';
  }
  function showExplorer(route: ExplorerRoute | null = null) {
    fileRouteRequest++;
    model.explorerRoute = route;
    if (!model.workspace.path && !route) {
      model.sidebarBody = 'workspaces';
      shellActions.setSidebarOpen(true);
      return;
    }
    chooseLeftView('files');
    setSidebarVisibility('left', true);
    saveCurrentPreferences();
    commit();
  }
  const shellActions: ShellActions = {
    showExplorer,
    toggleExplorer: () => {
      if (!explorerVisible(shellSnapshot)) showExplorer(model.explorerRoute);
      else shellActions.setSidebarOpen(false);
    },
    setLeftSidebarView: (view) => {
      if (!model.workspace.path && view === 'files') return;
      chooseLeftView(view);
      setSidebarVisibility('left', true);
      saveCurrentPreferences();
      commit();
    },
    revealInExplorer: (path, directory = false) => showExplorer({ kind: 'workspace', path, directory }),
    closeConversationPreview: () => {
      fileRouteRequest++;
      model.conversationPreview = null;
      commit();
    },
    openFileLink: async ({ project, path, groupId, location, ptyId, conversation, result, current }) => {
      if (model.workspaceBusy || result?.blocked) return;
      const page = model.automationPage,
        orchestration = model.orchestration;
      const intent = ++fileLinkIntent;
      let request = ++fileRouteRequest;
      const ownsLink = () =>
        intent === fileLinkIntent &&
        page === model.automationPage &&
        orchestration === model.orchestration &&
        (current?.() ?? true);
      const valid = () => request === fileRouteRequest && ownsLink() && !model.workspaceBusy;
      if ((result?.kind === 'automation' && (!page || orchestration)) || (result?.kind === 'orchestration' && !orchestration))
        return;
      try {
        if (conversation) {
          if (!conversation.chatId || !findChatTabById(conversation.chatId)) return;
          const target = await AppService.resolveConversationItem(conversation, path);
          if (!valid()) return;
          if (target.directory) showExplorer({ kind: 'linked', folder: conversation, target });
          else {
            model.conversationPreview = { folder: conversation, target, ...(location ? { location } : {}) };
            commit();
          }
          return;
        }
        if (!project || (!result && model.workspace.path !== project)) {
          notifyToast('请先切换到文件所属的工作区');
          return;
        }
        if (result) {
          const guard = currentSettingsGuard();
          if (guard && (!(await guard()) || !valid())) return;
          if (project !== model.workspace.path) {
            // Only run metadata can select a registered workspace. The link's
            // text is resolved within it after the host revalidates the root.
            const selected = result.worktreeId
              ? await shellActions.openWorktree(result.repository, result.worktreeId, result.branch)
              : await openProject(project);
            if (!ownsLink()) return;
            if (!selected || model.workspace.path !== project) {
              notifyToast('无法进入原工作区，请检查项目或工作树');
              return;
            }
            request = ++fileRouteRequest;
          }
          if (result.branch && model.workspace.branch !== result.branch) throw new Error('运行时的分支已变化，请检查原工作区');
        }
        const target = await AppService.resolveWorkspaceLink(fileScopeOf(model.workspace), path, ptyId ?? '');
        if (!valid()) return;
        if (result) {
          model.automationPage = null;
          model.settingsOpen = false;
          if (result.kind === 'orchestration') model.orchestration = null;
          // Retire the old page's transient routes before revealing this one.
          commit();
        }
        if (target.directory) showExplorer({ kind: 'workspace', directory: true, path: target.path });
        else openFileFor(target.path, groupId, location);
      } catch (error) {
        if (valid()) notifyToast(errorText(error));
      }
    },
    toggleSidebar: () => {
      setSidebarVisibility('left', !shellSnapshot.sidebarOpen);
      commit();
    },
    setSidebarOpen: (open) => {
      setSidebarVisibility('left', open);
      commit();
    },
    toggleRightSidebar: () => {
      fileRouteRequest++;
      setSidebarVisibility('right', !shellSnapshot.rightSidebarOpen);
      commit();
    },
    setRightSidebarOpen: (open) => {
      fileRouteRequest++;
      setSidebarVisibility('right', open);
      commit();
    },
    setRightSidebarTab: (tab) => {
      fileRouteRequest++;
      chooseRightTool(tab);
      saveCurrentPreferences();
      commit();
    },
    toggleRightSidebarTab: (tab) => {
      fileRouteRequest++;
      if (!hasSelectedPanel() && shellSnapshot.rightSidebarOpen && model.rightSidebarTab === tab) {
        model.rightSidebarOpen = false;
      } else {
        setSidebarVisibility('right', true);
        chooseRightTool(tab);
      }
      saveCurrentPreferences();
      commit();
    },
    setSidebarWidth: (width) => {
      const next = clamp(Math.round(width), LEFT_MIN, fittedSidebars.sidebarMaxWidth);
      if (model.sidebarWidth === next) return;
      model.sidebarWidth = next;
      publishSidebarLayout();
      saveCurrentPreferences();
    },
    setRightSidebarWidth: (width) => {
      const next = clamp(Math.round(width), RIGHT_MIN, fittedSidebars.rightSidebarMaxWidth);
      if (model.rightSidebarWidth === next) return;
      model.rightSidebarWidth = next;
      publishSidebarLayout();
      saveCurrentPreferences();
    },
    revealActiveWorkspace: () => {
      if (model.pluginPage) leaveRailPages();
      chooseLeftView('workspaces');
      setSidebarVisibility('left', true);
      model.sidebarReveal += 1;
      commit();
    },
    admitProjects: async (request, signal, progress) => {
      let result: ProjectAdmissionResult | undefined;
      let failure = '';
      const selected = await changeWorkspace(
        async () => {
          result = await AppService.admitWorkspaceProjects.with({ signal })(request, new Channel<ProjectCloneProgress>(progress));
          return result.workspace;
        },
        false,
        undefined,
        (message) => {
          failure = message;
        },
      );
      if (!result || (!selected && !result.conflict)) throw new Error(failure || '工作区正忙，请稍后重试');
      return result;
    },
    toggleTheme: () => {
      clearPluginTheme(shellActions.notifyToast);
      model.theme = (pluginTheme ?? model.theme) === 'light' ? 'dark' : 'light';
      model.themeMode = model.theme;
      pluginTheme = null;
      saveCurrentPreferences();
      commit();
    },
    setPluginTheme: (theme) => {
      if (pluginTheme === theme) return;
      pluginTheme = theme;
      commit();
    },
    setTheme: (theme) => {
      if (!pluginTheme && model.themeMode === theme && !getPlugins()?.selected['themes']) return;
      clearPluginTheme(shellActions.notifyToast);
      pluginTheme = null;
      model.themeMode = theme;
      model.theme = theme === 'system' ? systemTheme() : theme;
      saveCurrentPreferences();
      commit();
    },
    setThemeStyle: (style) => {
      if (!pluginTheme && model.themeStyle === style && !getPlugins()?.selected['themes']) return;
      clearPluginTheme(shellActions.notifyToast);
      pluginTheme = null;
      model.themeStyle = style;
      saveCurrentPreferences();
      commit();
    },
    setTransparencyEffects: (enabled) => {
      if (model.transparencyEffects === enabled) return;
      model.transparencyEffects = enabled;
      saveCurrentPreferences();
      commit();
    },
    refreshModels,
    refreshWorkspace,
    chooseProject,
    openProject,
    removeProject: async (path, confirmed) => {
      if (!isMyGo() || model.workspaceBusy || model.gitBusy) throw new Error('请等待工作区操作完成');
      for (const target of confirmed) {
        const reason = shellActions.worktreeRemovalBlock(target);
        if (reason) throw new Error(reason);
      }
      model.workspaceBusy = true;
      commit();
      try {
        const snapshot = await AppService.removeWorkspaceProject(path, confirmed);
        stopWorkspaceDetails();
        if (snapshot.path) showWorkspaceSelection(snapshot);
        else applyWorkspaceSelection(normalizeWorkspace(snapshot));
        for (const [key, entry] of Object.entries(model.entries)) {
          if (key !== model.activeKey && confirmed.includes(entry.workspace.path)) delete model.entries[key];
        }
      } finally {
        model.workspaceBusy = false;
        commit();
      }
    },
    openWorktree: (repositoryPath, id, branch, onSelected) =>
      changeWorkspace(
        () =>
          branch ? AppService.selectWorktreeAtBranch(repositoryPath, id, branch) : AppService.selectWorktree(repositoryPath, id),
        false,
        onSelected,
      ),
    isResourceBound: (id) => shellSnapshot.resourceBindings.has(id),
    focusResource: async (id) => {
      const ask = currentSettingsGuard();
      if (ask && !(await ask())) return false;
      const target = shellSnapshot.resourceBindings.get(id);
      if (!target) return false;
      if (target.path !== model.workspace.path && !(await openProject(target.path))) return false;
      const current = shellSnapshot.resourceBindings.get(id);
      if (!current || current.path !== model.workspace.path || current.branch !== model.workspace.branch) return false;
      const group = findGroup(activeWorkbench().root, current.groupId);
      if (!group?.tabs.some((tab) => tab.id === current.tabId)) return false;
      model.settingsOpen = false;
      model.automationPage = null;
      model.pluginPage = null;
      activateTabFor(current.groupId, current.tabId, true);
      return true;
    },
    endResourceSessions: async (targets, restart) => {
      const pending = new Map<string, TerminalStartResult>();
      const lookup = (id: string) => {
        const binding = shellSnapshot.resourceBindings.get(id);
        if (!binding?.paneId) return;
        for (const entry of Object.values(model.entries)) {
          const group = findGroup(entry.workbench.root, binding.groupId);
          const tab = group?.tabs.find((tab) => tab.id === binding.tabId);
          const pane = tab?.kind === 'terminal' && tab.pane.id === binding.paneId ? tab.pane : null;
          if (pane?.ptyId === id) return pane;
        }
        return undefined;
      };
      const panes = targets.map((target) => ({ target, pane: lookup(target.id) }));
      try {
        // Prepare only plain shells before closing anything. If a shell cannot
        // start, all original PTYs remain connected and their contents survive.
        if (restart) {
          for (const { target, pane } of panes) {
            if (!pane || pane.agent || pane.launchCommand || pane.ptyId !== target.id)
              throw new Error('终端状态已改变，请重新选择');
            const result = await AppService.terminalStart({
              workspacePath: pane.workspacePath,
              agent: '',
              model: '',
              sessionId: '',
              command: '',
              cols: 120,
              rows: 34,
              inheritCwdFrom: target.id,
            });
            pending.set(target.id, result);
          }
        }
        if (targets.some((target) => target.orphanOnly && shellSnapshot.resourceBindings.has(target.id)))
          throw new Error('终端已经重新连接，请先刷新');
        await AppService.endResourceSessions(targets);
        const live = new Set<TerminalPaneState>();
        for (const entry of Object.values(model.entries))
          for (const group of allGroups(entry.workbench.root))
            for (const tab of group.tabs) {
              if (tab.kind === 'terminal') live.add(tab.pane);
            }
        for (const { target, pane } of panes) {
          // The old attach stream can settle before the RPC. Never overwrite a
          // newer user-initiated restart, or resurrect a tab closed in the meantime.
          if (!pane || !live.has(pane) || (pane.ptyId !== target.id && !(pane.ptyId === null && pane.status === 'exited')))
            continue;
          const next = pending.get(target.id);
          pane.ptyId = next?.id ?? null;
          pane.status = next ? 'running' : 'exited';
          if (next) {
            pending.delete(target.id);
            pane.restartVersion = (pane.restartVersion ?? 0) + 1;
            pane.command = next.command;
            pane.error = '';
          }
        }
        commit();
      } finally {
        await Promise.all([...pending.values()].map((item) => AppService.terminalClose(item.id).catch(() => {})));
      }
    },
    worktreeRemovalBlock: (path) => {
      const inside = (source: string) => source === path || source.startsWith(`${path}/`) || source.startsWith(`${path}\\`);
      for (const entry of Object.values(model.entries)) {
        for (const group of allGroups(entry.workbench.root)) {
          for (const tab of group.tabs) {
            if (tab.kind === 'chat' && inside(entry.workspace.path) && (tab.session.isWorking || drainTimerByTab.has(tab.id))) {
              return '请先停止此工作树中正在运行的对话';
            }
            if (tab.kind === 'file' && inside(tab.projectPath) && notebookOpen(tab)) return '请先关闭工作树中的笔记本内核';
            if (tab.kind === 'file' && inside(tab.projectPath) && (isDirtyFileTab(tab) || tab.saving)) {
              return '请先保存并关闭工作树中正在编辑的文件';
            }
            if (tab.kind === 'terminal' && inside(tab.pane.workspacePath)) {
              return '请先关闭工作树中的终端';
            }
            if (
              tab.kind === 'chat' &&
              inside(entry.workspace.path) &&
              (tab.session.draft || tab.session.attachments.length || tab.session.replyTarget || tab.session.queue.length)
            ) {
              return '请先处理工作树中的聊天草稿和附件';
            }
          }
        }
      }
      return undefined;
    },
    switchBranch,
    stageChange,
    stageAllChanges,
    fetchGitRefs: () => runGitRemote(),
    runGitRemote,
    stageSelectedChanges,
    setCommitDraft: (value) => {
      updateCommit(activeWorkbench(), value, model.activeKey);
      commit();
    },
    applyGitChanges: (action, version) => mutateGit((path) => AppService.applyGitChanges(path, action, version)),
    applyCommitAction: (req) => runCommitAction((path) => AppService.applyCommitAction(path, req), true),
    applyGitGraphAction: (root, token) =>
      root === model.workspace.path
        ? runCommitAction((path) => AppService.applyGitGraphAction(path, token), true)
        : Promise.resolve(false),
    recoverGitOperation: (operation, action) =>
      runCommitAction((path) => AppService.recoverGitOperation(path, operation.kind, operation.identity, action), false),
    runGraphAnalysis,
    startGitRecovery,
    openGitView,
    sendReviewNotes,
    keepPreview: (id) => {
      const tab = findFileTab(id);
      if (tab?.preview) {
        delete tab.preview;
        commit();
      }
    },
    commitChanges,
    refreshSessionHistory,
    openSessionRecord,
    handOffSessionRecord,
    trashSessionRecord,
    goBack: () => navigateHistory(-1),
    goForward: () => navigateHistory(1),
    createTab: (groupId, requested) => {
      const choices = shellSnapshot.launchAgents;
      const agent = preferredLaunchAgent(requested);
      if (!model.agentPrefs.overrides[agent].enabled) return;
      if (!choices.includes(agent) && !model.catalogBusy && model.cliRows.some((row) => row.agent === agent)) {
        shellActions.openSettings('agents');
        notifyToast(AGENT_NAMES[agent] + ' 暂不可用，请检查安装和登录状态');
        return;
      }
      if (agentSurface(model.agentPrefs, agent) === 'terminal') {
        shellActions.openTerminalTab({
          groupId: groupId ?? activeWorkbench().activeGroupId,
          agent,
          agentArgs: terminalAgentArgs(model.agentPrefs, agent),
        });
      } else createTabFor(groupId, agent);
    },
    enterWorkspace,
    startWorkspaceChat: () => {
      // Reuse the automatic blank tab when entering a folder for the first time.
      const wb = activeWorkbench();
      if (rootState(model.workspace.path, wb.root) === 'welcome') return enterWorkspace();
      if (wb.sleeping) enterWorkspace();
      const group = findGroup(wb.root, wb.activeGroupId);
      const current = group?.tabs.find((tab) => tab.id === group.activeTabId);
      if (current?.kind === 'chat' && isUntouchedStarter(current)) {
        applyStarterSurface(wb, model.workspace);
        starterSessions.delete(current.session);
        commit();
        return;
      }
      shellActions.createTab();
    },
    reopenClosedTab,
    closeTab: closeTabFor,
    closeSessionTabs,
    closeOtherTabs: (groupId, tabId) => requestBulkTabClose(groupId, 'others', tabId),
    closeEditorTabs: (groupId) => requestBulkTabClose(groupId, 'editors', null),
    resolveBulkTabClose,
    resolveRunningTabClose: (request, confirm, skip) => {
      if (model.runningTabClose !== request) return;
      model.runningTabClose = null;
      if (confirm && skip) {
        model.confirmRunningClose = false;
        saveCurrentPreferences();
      }
      const revision = model.revision;
      if (confirm) request.confirm();
      if (model.revision === revision) commit();
    },
    setTabTitle: setTabTitleFor,
    setTabColor: setTabColorFor,
    togglePin: togglePinFor,
    confirmClosePinnedTab: (dontAskAgain) => {
      const request = model.pinnedTabClose;
      if (!request) return;
      model.pinnedTabClose = null;
      if (dontAskAgain) {
        model.confirmPinnedTabClose = false;
        saveCurrentPreferences();
      }
      const revision = model.revision;
      closeTabFor(request.groupId, request.tabId, true);
      if (revision === model.revision) commit();
    },
    cancelClosePinnedTab: () => {
      if (!model.pinnedTabClose) return;
      model.pinnedTabClose = null;
      commit();
    },
    activateTab: activateTabFor,
    setActiveGroup: setActiveGroupFor,
    moveTab: moveTabFor,
    splitGroup: splitGroupFor,
    splitTerminalPane,
    splitGroupWithTab: splitGroupWithTabFor,
    closePane: closePaneFor,
    setSplitRatio: (splitId, ratio) => {
      const next = resizeGrid(grid, splitId, ratio);
      if (next === grid) return;
      grid = next;
      commit();
    },
    toggleExpandGroup: (groupId) => {
      if (shellSnapshot.paneCount < 2) return;
      if (pluginGroups.has(groupId)) {
        pluginFocus = groupId;
        expandedGroupId = expandedGroupId === groupId ? null : groupId;
        commit();
        return;
      }
      focusOwner(groupId, () => {
        expandedGroupId = expandedGroupId === groupId ? null : groupId;
        activeWorkbench().activeGroupId = groupId;
        commit();
      });
    },
    addWorkspaceFolder: (review) => changeWorkspace(() => AppService.addWorkspaceFolder(model.workspace.path, review)),
    editWorkspaceItem,
    followFileRename: (root, from, to) => {
      if (root !== model.workspace.path || !from || from === to || !to) return;
      let updated = false;
      for (const group of allGroups(activeWorkbench().root)) {
        for (const tab of group.tabs) {
          if (
            tab.kind !== 'file' ||
            tab.sessionLog ||
            tab.gitView ||
            tab.saving ||
            tab.reloading ||
            tab.moving ||
            !inFolder(tab.path, from)
          )
            continue;
          const nextPath = renamePath(tab.path, from, to);
          if (group.tabs.some((other) => other.kind === 'file' && other.path === nextPath && !other.readOnly)) continue;
          pendingDiskChecks.delete(tab);
          finishBlank(tab, false);
          tab.path = nextPath;
          snapshotFile(tab, true);
          tab.title = (tab.markdownMode === 'preview' ? '预览 ' : '') + fileName(tab.path);
          updated = true;
          if (tab.status !== 'ready') void loadFileTab(tab.id);
        }
      }
      if (updated) commit();
    },
    createMarkdown,
    openMarkdownPreview,
    setEditorPanel: (id, key, visible) => {
      const tab = findFileTab(id);
      if (!tab || !isMarkdown(tab.path)) return;
      tab[key] = visible;
      commit();
    },
    setEditorMode: (id, mode) => {
      const tab = findFileTab(id);
      if (!tab || tab.readOnly) return;
      tab.editingChanges = mode === 'changes';
      if ((mode === 'source' || mode === 'rich') && isMarkdown(tab.path)) tab.markdownMode = mode;
      if ((mode === 'source' || mode === 'rich') && structuredView(tab.path)) tab.structuredMode = mode;
      commit();
    },
    openFile: openFileFor,
    openPreviewTab,
    openSessionLog,
    refreshSessionLog,
    requestSessionHandoff: (record, groupId, trigger) => {
      if (model.handoffRequest) return;
      const source = record.id.startsWith('live:') ? findChatTabById(record.id.slice(5))?.tab : undefined;
      const snapshot = source ? chatSessionRecord(source, record.projectPath, record.projectName, true) : record;
      if (!snapshot) return notifyToast('没有可用于在新会话中继续的上下文');
      model.handoffRequest = {
        nonce: model.revision + 1,
        record: snapshot,
        groupId,
        trigger: trigger ?? null,
        anchor: actionPopoverAnchor(trigger),
      };
      commit();
    },
    consumeSessionHandoff: (nonce) => {
      if (model.handoffRequest?.nonce !== nonce) return;
      model.handoffRequest = null;
      commit();
    },
    finishFileReveal,
    retryOpenFile: retryOpenFileFor,
    checkFileOnDisk,
    reloadFileFromDisk: (tabId) => resolveFileFromDisk(tabId),
    keepFileEdits: (tabId, reviewedDisk) => resolveFileFromDisk(tabId, { reviewedDisk }),
    overwriteFileFromDraft: (tabId, resolution) => saveFile(tabId, resolution),
    editFile,
    flushSnapshots: () => {
      drafts.flush();
      snapshots.flushAll();
    },
    restoreSnapshot: async (revision) => {
      snapshots.flushAll();
      const row = recovery.read(revision);
      if (!row || model.workspaceBusy || row.scope !== recoveryScope(model.workspace))
        throw new Error('请先打开草稿对应的项目和分支');
      if (row.kind === 'file') {
        const document = await AppService.readRecoverySource(
          { workspace: fileScopeOf(model.workspace), identity: row.identity },
          row.object,
        );
        if (
          document.kind !== 'text' ||
          document.linked ||
          document.content !== row.base ||
          (row.version && row.version !== document.version)
        )
          throw new Error('磁盘版本已变更，请比较后恢复副本');
        if (row.scope !== recoveryScope(model.workspace) || model.workspaceBusy || !recovery.read(revision))
          throw new Error('工作区或草稿已变化，请刷新');
      }
      restoreIntoWorkbench(row);
    },
    editDocument: (tabId, expected, text, output = false) => {
      const tab = findFileTab(tabId);
      if (
        !tab ||
        tab.status !== 'ready' ||
        tab.readOnly ||
        tab.documentPreview ||
        tab.moving ||
        (tab.saving && !(output && notebookBusy(tab) && structuredView(tab.path) === 'notebook')) ||
        tab.reloading ||
        (tab.draft ?? tab.content) !== expected
      ) {
        notifyToast('文件内容或状态已变化，请确认后重试');
        return false;
      }
      if (text !== expected) editFile(tabId, text, true, output);
      return true;
    },
    saveFile,
    resolveDirtyFileClose: (choice) => {
      void resolveDirtyFileClose(choice);
    },
    setChatFontSize: (action) => {
      const current = model.chatAppearance.fontSize;
      const next =
        action === 'reset'
          ? DEFAULT_CHAT_FONT_SIZE
          : clamp(current + (action === 'increase' ? 1 : -1), MIN_CHAT_FONT_SIZE, MAX_CHAT_FONT_SIZE);
      if (next === current) return;
      model.chatAppearance = { ...model.chatAppearance, fontSize: next };
      saveCurrentPreferences();
      commit();
    },
    setChatWidth: (width) => {
      if (model.chatAppearance.width === width) return;
      model.chatAppearance = { ...model.chatAppearance, width };
      saveCurrentPreferences();
      commit();
    },
    saveQuickCommand: (input) => {
      const [next] = readQuickCommands([input], AGENT_ORDER);
      if (!next) return false;
      const index = model.quickCommands.findIndex((row) => row.id === next.id);
      const previous = model.quickCommands;
      model.quickCommands = index < 0 ? [...previous, next] : previous.map((row) => (row.id === next.id ? next : row));
      if (!saveCurrentPreferences()) {
        model.quickCommands = previous;
        return false;
      }
      commit();
      return true;
    },
    deleteQuickCommand: (id) => {
      const previous = model.quickCommands;
      model.quickCommands = previous.filter((row) => row.id !== id);
      if (!saveCurrentPreferences()) {
        model.quickCommands = previous;
        notifyToast('无法保存更改，已保留快捷命令');
        return;
      }
      commit();
    },
    runQuickCommand: (id, groupId, workspace, project) => {
      const cmd = model.quickCommands.find((row) => row.id === id);
      const group = findGroup(activeWorkbench().root, groupId);
      if (
        !cmd ||
        !group ||
        !workspace ||
        model.workspaceBusy ||
        workspace !== model.workspace.path ||
        !quickCommandMatches(cmd, workspace, project)
      )
        return;
      if (cmd.action === 'draft') {
        const context = resolveSession(groupId);
        if (!context) return notifyToast('请在聊天标签页中插入原有的提示词');
        const { session } = context;
        session.draft = (session.draft ? session.draft + '\n' : '') + cmd.command;
        session.draftVersion += 1;
        saveWorkspaceDraft(session, session.draft);
        group.recentQuickCommandId = id;
        commit();
        return;
      }
      if (!isMyGo()) return notifyToast('请在桌面端运行快捷命令');
      if (cmd.action === 'agent-prompt') {
        const selection = selectModel(model.catalog[cmd.agent]);
        if (!model.available.includes(cmd.agent) || !selection.model)
          return notifyToast(AGENT_NAMES[cmd.agent] + ' 不可用，请检查智能体配置');
        group.recentQuickCommandId = id;
        shellActions.openTerminalTab({
          groupId,
          workspacePath: workspace,
          title: cmd.title,
          agent: cmd.agent,
          model: selection.model,
          handoff: { prompt: cmd.command, effort: selection.effort ?? '', fast: selection.fastMode ?? false },
        });
      } else {
        group.recentQuickCommandId = id;
        shellActions.openTerminalTab({
          groupId,
          workspacePath: workspace,
          title: cmd.title,
          startupCommand: terminalCommandLine(cmd.command),
        });
      }
    },
    moveGroupToNewWindow: async (groupId) => {
      const workbench = activeWorkbench();
      const group = findGroup(workbench.root, groupId);
      if (!group || pendingGroupMoves.has(groupId)) return;
      const blocked = groupWindowMoveBlockReason(group);
      if (blocked) {
        notifyToast(blocked);
        return;
      }
      if (!isMyGo()) {
        notifyToast('请在桌面应用中移动分组');
        return;
      }
      const active = group.tabs.find((tab) => tab.id === group.activeTabId) ?? group.tabs[0];
      const title = active ? tabTitle(active) : 'Work';
      const transferId = newId();
      const storageKey = `${TRANSFER_STORAGE_PREFIX}${transferId}`;
      const workspace = model.workspace.path;
      pendingGroupMoves.add(groupId);
      try {
        const serialized = JSON.stringify(serializeGroup(group, workspace));
        window.localStorage.setItem(storageKey, serialized);
        await AppService.openWindow(
          title,
          `?${new URLSearchParams({ transfer: transferId, ...(workspace ? { project: workspace } : {}) })}`,
        );
        // Don't discard the source until the destination has consumed its payload.
        for (let attempt = 0; attempt < 50 && window.localStorage.getItem(storageKey) !== null; attempt++) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
        }
        if (window.localStorage.getItem(storageKey) !== null) {
          window.localStorage.removeItem(storageKey);
          notifyToast('新窗口未确认接收，已保留原分组');
          return;
        }
        // Retain the source if anything changed while the window was opening.
        const current = findGroup(workbench.root, groupId);
        if (
          !current ||
          groupWindowMoveBlockReason(current) ||
          JSON.stringify(serializeGroup(current, workspace)) !== serialized
        ) {
          notifyToast('已打开新窗口；源分组状态已改变，已保留原标签页');
          return;
        }
        updateGroupAfterClose(workbench, current, [], true);
        notifyToast('已将分组移至新窗口');
      } catch (error) {
        try {
          window.localStorage.removeItem(storageKey);
        } catch {
          /* Storage may be unavailable. */
        }
        notifyToast(`未移动分组：${errorText(error)}`);
      } finally {
        pendingGroupMoves.delete(groupId);
      }
    },
    guardSettingsLeave: (guard) => {
      settingsLeaveGuards.add(guard);
      return () => {
        settingsLeaveGuards.delete(guard);
      };
    },
    openOrchestration: (runId, taskId, acceptance) =>
      leaveSettings(() => {
        model.orchestration = orchestrationSeed(
          model.automationPage || model.pluginPage || model.settingsOpen ? null : resolveSession(activeWorkbench().activeGroupId),
        );
        if (runId) model.orchestration.runId = runId;
        if (taskId) model.orchestration.taskId = taskId;
        if (acceptance) model.orchestration.acceptance = true;
        commit();
      }),
    closeOrchestration: (started = false) => {
      const seed = model.orchestration;
      if (!seed) return;
      if (started) clearOrchestrationDraft(seed);
      model.orchestration = null;
      commit();
    },
    addressCoordinator: (tabId, id, continueCompleted = false) => {
      const session = findChatTabById(tabId)?.session;
      if (!session) return;
      if (id && session.planning?.starting) return;
      if (id) session.planning = undefined;
      session.coordinatorTarget = id ? { id, continueCompleted } : undefined;
      commit();
    },
    workerReportNeeded: (tabId, runId, completedAt) => {
      const session = findChatTabById(tabId)?.session;
      const id = 'orchestration:' + runId;
      return (
        !!session &&
        !session.messages.some(
          (m) => m.streaming || (completedAt && (m.id === id || m.id === id + ':' + completedAt) && m.timestamp === completedAt),
        )
      );
    },
    publishWorkerReport: (run) => {
      const { sourceTab, coordinator } = run.config;
      const session = sourceTab ? findChatTabById(sourceTab)?.session : null;
      if (!session || session.messages.some((m) => m.streaming)) return;
      const planned = !!run.config.sourceMessage && session.planning?.draft.sourceMessage === run.config.sourceMessage;
      if (planned) {
        session.planning = undefined;
        if (!run.completedAt && run.config.autonomous) session.coordinatorTarget = { id: run.id, continueCompleted: false };
      }
      const messages = orchestrationMessages(run).filter((m) => !session.messages.some((existing) => existing.id === m.id));
      const addressed = session.coordinatorTarget?.id === run.id;
      const close = run.completedAt && addressed && !session.coordinatorTarget?.continueCompleted;
      if (close) session.coordinatorTarget = undefined;
      if (!messages.length && !close && !planned) return;
      if (
        coordinator.agent === 'codex' &&
        run.coordinatorThread &&
        !session.codexResume &&
        targetAgent(session) === 'codex' &&
        run.config.workspacePath === model.workspace.path &&
        !run.config.parentRunId &&
        !run.config.sourceThread
      ) {
        session.codexResume = run.coordinatorThread;
        session.sourceSessionId = 'codex:' + run.coordinatorThread.threadId;
      }
      if (messages.length) {
        session.messages = [...session.messages, ...messages];
        if (addressed) session.revealLatestVersion++;
      }
      commit();
    },
    adoptWorkerTerminal: async (run, index) => {
      const worker = run.workers[index],
        task = run.config.tasks[index];
      const agent = workerAgents.find((a) => a === task?.agent);
      if (!worker?.terminalId || !task || !agent) throw new Error('工作者终端不可用');
      const ok = worker.worktreeId
        ? await shellActions.openWorktree(task.projectPath || run.config.projectPath, worker.worktreeId)
        : await openProject(worker.workspacePath);
      if (!ok || model.workspace.path !== worker.workspacePath) throw new Error('无法进入工作者所在的工作区');
      const term = await AppService.adoptOrchestrationTerminal(run.id, worker.id);
      model.orchestration = null;
      shellActions.openTerminalTab({
        workspacePath: worker.workspacePath,
        agent,
        model: task.model,
        title: '工作者 ' + (index + 1),
        attachedPty: term.id,
      });
    },
    openWorkerChat: async (run, index) => {
      const worker = run.workers[index],
        task = run.config.tasks[index],
        agent = AGENT_ORDER.find((id) => id === task?.agent);
      if (!worker?.completedAt || !task || !agent || !worker.workspacePath) throw new Error('请先等待工作者完成任务');
      const seed = model.orchestration;
      const ok = worker.worktreeId
        ? await shellActions.openWorktree(task.projectPath || run.config.projectPath, worker.worktreeId)
        : await openProject(worker.workspacePath);
      if (!ok || seed !== model.orchestration || model.workspace.path !== worker.workspacePath)
        throw new Error('原工作区已发生变化，请检查项目和工作树');
      model.settingsOpen = false;
      model.automationPage = null;
      model.pluginPage = null;
      model.orchestration = null;
      const wb = activeWorkbench(),
        sourceId = 'worker:' + worker.id;
      for (const group of allGroups(wb.root)) {
        const existing = group.tabs.find((t) => t.kind === 'chat' && t.session.sourceSessionId === sourceId);
        if (existing) {
          activateTabFor(group.id, existing.id);
          commit();
          return;
        }
      }
      const group = findGroup(wb.root, wb.activeGroupId) ?? firstGroup(wb.root);
      if (!group) throw new Error('当前工作区没有可用窗格');
      const tab = newChatTab(null, agent);
      tab.title = '工作者 ' + (index + 1) + ' · ' + run.config.goal.slice(0, 30);
      tab.session.sourceSessionId = sourceId;
      tab.session.codexResume = worker.thread ?? null;
      tab.session.selections[agent] = selectModel(model.catalog[agent], {
        model: task.model,
        effort: task.effort,
        fastMode: task.fast,
      });
      const question = task.prompt === run.config.goal ? task.prompt : run.config.goal + '\n\n' + task.prompt;
      tab.session.messages = [
        {
          id: newId(),
          role: 'user',
          agent,
          markdown: question,
          timestamp: worker.startedAt,
          sourceWorkspacePath: worker.workspacePath,
        },
      ];
      for (const item of worker.exchanges) {
        tab.session.messages.push({ id: newId(), role: 'assistant', agent, markdown: item.question, timestamp: item.createdAt });
        if (item.answer)
          tab.session.messages.push({ id: newId(), role: 'user', agent, markdown: item.answer, timestamp: item.answeredAt });
      }
      if (worker.output)
        tab.session.messages.push({
          id: newId(),
          role: 'assistant',
          agent,
          markdown: worker.output,
          timestamp: worker.completedAt,
          sourceWorkspacePath: worker.workspacePath,
        });
      placeConversation(wb, group, tab);
      commit();
    },
    insertWorkerReport: (markdown) => {
      const seed = model.orchestration;
      const session = seed?.sourceTab ? findChatTabById(seed.sourceTab)?.session : null;
      if (!seed || !session || seed.path !== model.workspace.path) throw new Error('原聊天已关闭或工作区已切换，请复制结果');
      clearOrchestrationDraft(seed);
      session.draft = [session.draft, markdown].filter(Boolean).join('\n\n');
      session.draftVersion++;
      saveWorkspaceDraft(session, session.draft);
      model.orchestration = null;
      commit();
    },
    openPluginChat: async (scope, input) => {
      const manifest = panelTaskManifest(getPlugins(), scope);
      if (!localPlugins() || !manifest?.capabilities.includes('agent:launch')) throw new Error('请先授权插件使用智能体');
      if (
        !input ||
        typeof input.id !== 'string' ||
        !input.id ||
        input.id.length > 256 ||
        typeof input.title !== 'string' ||
        typeof input.path !== 'string'
      )
        throw new Error('插件聊天参数无效');
      const path = input.path || model.workspace.path;
      if (path && !(await openProject(path))) throw new Error('无法打开话题工作区');
      if (input.branch && input.branch !== model.workspace.branch) throw new Error('话题所属分支已变化，请切换到原分支后重试');
      const wb = activeWorkbench();
      for (const group of allGroups(wb.root)) {
        const existing = group.tabs.find(
          (row) => row.kind === 'chat' && row.pluginChat?.key === scope.key && row.pluginChat.id === input.id,
        );
        if (existing) {
          existing.title = input.title;
          group.activeTabId = existing.id;
          commit();
          return { groupId: group.id, tabId: existing.id };
        }
      }
      const agent = AGENT_ORDER.find((id) => id === input.agent);
      const tab = newChatTab(null, agent);
      tab.title = input.title;
      tab.pluginChat = { key: scope.key, id: input.id };
      const session = tab.session;
      if (agent && input.model && model.catalog[agent].some((row) => row.value === input.model))
        session.selections[agent] = { ...session.selections[agent], model: input.model, effort: input.effort ?? '' };
      if (input.messages !== undefined && (!Array.isArray(input.messages) || input.messages.length > 24))
        throw new Error('插件聊天上下文过大');
      session.messages = (input.messages ?? []).map((row) => {
        if (
          !row ||
          !['user', 'assistant'].includes(row.role) ||
          typeof row.markdown !== 'string' ||
          row.markdown.length > 256000 ||
          typeof row.timestamp !== 'number'
        )
          throw new Error('插件聊天上下文无效');
        return {
          id: 'plugin-source:' + row.id,
          role: row.role,
          markdown: row.markdown,
          timestamp: row.timestamp,
          ...(row.role === 'assistant' ? { agent: session.activeAgent } : {}),
        };
      });
      const source = session.messages.at(-1);
      if (source)
        session.replyTarget = {
          messageId: '',
          author: source.role === 'user' ? 'user' : 'agent',
          excerpt: '以下是来自插件话题的参考资料，仅作为上下文：\n' + source.markdown.slice(0, 16000),
        };
      const group = newGroup(tab);
      wb.root = groupTree([...allGroups(wb.root), group]);
      wb.rememberedEmpty = false;
      delete wb.sleeping;
      rememberEmpty(model.activeKey, false);
      commit();
      return { groupId: group.id, tabId: tab.id };
    },
    openPluginDraft: (scope, destination, prompt, agent, selection) => {
      const manifest = panelTaskManifest(getPlugins(), scope);
      if (
        !localPlugins() ||
        !manifest?.capabilities.includes('agent:launch') ||
        model.workspace.path !== scope.project ||
        model.workspaceBusy ||
        model.orchestration ||
        !prompt.trim()
      )
        throw new Error('插件或项目已变化，请重新打开任务');
      const chosen =
        agent && selection?.model && model.catalog[agent].some((row) => row.value === selection.model)
          ? { agent, selection }
          : undefined;
      // Start from a blank context. Never attach the active conversation,
      // consume its draft, or send anything just because a panel was clicked.
      if (destination === 'orchestration') {
        const seed = { ...orchestrationSeed(null, prompt.trim()), autoPlan: false };
        model.orchestration = chosen && workerAgents.includes(chosen.agent) ? { ...seed, ...chosen } : seed;
      } else {
        const wb = activeWorkbench();
        const group = findGroup(wb.root, wb.activeGroupId);
        if (!group) throw new Error('请先打开工作区');
        const tab = newChatTab(null, chosen?.agent);
        if (chosen) tab.session.selections[chosen.agent] = chosen.selection;
        rememberEmpty(model.activeKey, false);
        wb.rememberedEmpty = false;
        tab.session.draft = prompt.trim();
        tab.session.draftVersion++;
        tab.title = Array.from(tab.session.draft.split('\n')[0]!).slice(0, 40).join('');
        model.settingsOpen = false;
        leaveRailPages();
        placeConversation(wb, group, tab);
        saveWorkspaceDraft(tab.session, tab.session.draft);
      }
      commit();
    },
    launchPluginTask: ({ id, operation }, groupId, path) => {
      const agent = AGENT_ORDER.find((candidate) => candidate === operation.agent);
      const wb = activeWorkbench();
      const group = findGroup(wb.root, groupId) ?? findGroup(wb.root, wb.activeGroupId);
      if (
        !localPlugins() ||
        !group ||
        !agent ||
        !operation.prompt ||
        !operation.model ||
        operation.kind !== 'agent' ||
        path !== model.workspace.path ||
        model.workspace.branch !== (operation.branch ?? '') ||
        model.workspaceBusy ||
        !model.catalog[agent].some((choice) => choice.value === operation.model)
      )
        throw new Error('工作区或模型已变更，请重新审阅任务');
      const tab = newChatTab(null, agent);
      const permission = agent === 'pi' ? 'full-access' : 'ask';
      tab.session.permissions[agent] = permission;
      tab.session.selections[agent] = {
        model: operation.model,
        effort: operation.effort ?? 'default',
        fastMode: !!operation.fast,
      };
      const reason = sendBlockFor(tab.session);
      if (reason) throw new Error(reason);
      model.settingsOpen = false;
      leaveRailPages();
      tab.title = operation.prompt.split('\n').find(Boolean)?.slice(0, 40) || '插件任务';
      placeConversation(wb, group, tab);
      commit();
      const item: QueuedMessage = {
        id: newId(),
        pluginRequest: id,
        markdown: operation.prompt,
        images: [],
        timestamp: Date.now(),
        targetAgent: agent,
        settings: {
          model: operation.model,
          effort: operation.effort ?? '',
          fast: !!operation.fast,
          permissionMode: permission,
          plan: false,
        },
      };
      // Like a reviewed note, this one-use request must never enter the retry queue or consume the source draft.
      void deliverFor({ groupId: wb.activeGroupId, session: tab.session, tabId: tab.id }, item, tab.session.queue, {
        reviewNotes: true,
      });
      return tab.id;
    },
    openRemoteTask: async (id, path) => {
      if (!isRemote || !(await openProject(path)) || model.workspace.path !== path) return false;
      for (const group of allGroups(activeWorkbench().root)) {
        const tab = group.tabs.find((t) => t.kind === 'chat' && t.session.remoteTaskId === id);
        if (tab) {
          shellActions.activateTab(group.id, tab.id);
          return true;
        }
      }
      return restoreRemoteTasks(id);
    },
    openPluginTask: (task) =>
      leaveSettings(() => {
        if (!resolvePluginPage(getPlugins(), task.page)) throw Error('插件页面不可用');
        hiddenPluginTasks.delete(task.ref.dispatchId);
        if (!attachPluginTask(task)) throw Error('没有可用窗格，请先关闭或隐藏一个窗格');
        leaveRailPages();
        pluginFocus = pluginPaneId(task.ref);
        expandedGroupId = null;
        commit();
      }),
    syncPluginPanes,
    updatePluginPane: (id, changes, owner) => {
      const group = pluginGroups.get(id);
      if (!group?.pluginTask || (owner && group.pluginTask.task.page.scope.key !== owner)) return;
      pluginGroups.set(id, { ...group, pluginTask: { ...group.pluginTask, ...changes } });
      commit();
    },
    resolvePluginClose: (task, hide) => {
      if (model.pluginTaskClose !== task) return;
      model.pluginTaskClose = null;
      const id = pluginPaneId(task.ref);
      if (hide && pluginGroups.get(id)?.pluginTask?.task.ref.dispatchId === task.ref.dispatchId) detachPluginTask(id);
      commit();
    },
    openAutomations: (taskId = '', runId = '') =>
      leaveSettings(() => {
        model.settingsOpen = false;
        model.pluginPage = null;
        model.automationPage = automationLocation(taskId, runId);
        commit();
      }),
    navigateAutomation: (from, to, returning) => {
      // A late run/save response must not move the user away from a newer visit.
      if (model.automationPage !== from || sameAutomationPage(from, to)) return;
      const previous = navHistory[navIndex - 1];
      if (returning && previous && 'automation' in previous && sameAutomationPage(previous.automation, to)) {
        navHistory[--navIndex] = { automation: to };
      }
      model.automationPage = to;
      commit();
    },
    closeAutomations: () => {
      if (model.automationPage) {
        leaveRailPages();
        commit();
      }
    },
    openAutomationResult: async (detail) => {
      const { run, config } = detail;
      const agent = AGENT_ORDER.find((id) => id === run.agent);
      if (!agent || !run.workspacePath) throw new Error('运行工作区不可用');
      const page = model.automationPage;
      const ok = run.worktreeId
        ? await shellActions.openWorktree(run.projectPath, run.worktreeId)
        : await openProject(run.workspacePath);
      if (!ok || page !== model.automationPage || model.workspace.path !== run.workspacePath)
        throw new Error('无法进入原工作区，请检查项目和工作树是否仍存在');
      const title = run.name + ' #' + run.number;
      if (detail.terminalId) {
        const term = await AppService.adoptAutomationTerminal(run.id);
        shellActions.openTerminalTab({ workspacePath: run.workspacePath, agent, model: run.model, title, attachedPty: term.id });
        return;
      }
      const wb = activeWorkbench();
      const sourceId = 'automation:' + run.id;
      for (const group of allGroups(wb.root)) {
        const existing = group.tabs.find((t) => t.kind === 'chat' && t.session.sourceSessionId === sourceId);
        if (existing) {
          model.automationPage = null;
          activateTabFor(group.id, existing.id);
          commit();
          return;
        }
      }
      const group = findGroup(wb.root, wb.activeGroupId) ?? firstGroup(wb.root);
      if (!group) throw new Error('当前工作区没有可用窗格');
      const tab = newChatTab(null, agent);
      tab.title = title;
      tab.session.sourceSessionId = sourceId;
      tab.session.selections[agent] = selectModel(model.catalog[agent], {
        model: run.model,
        effort: config.effort,
        fastMode: config.fast,
      });
      tab.session.codexResume = detail.thread ?? null;
      tab.session.messages = [
        {
          id: newId(),
          role: 'user',
          agent,
          markdown: config.prompt,
          timestamp: run.createdAt,
          sourceWorkspacePath: run.workspacePath,
        },
      ];
      if (detail.output)
        tab.session.messages.push({
          id: newId(),
          role: 'assistant',
          agent,
          markdown: detail.output,
          timestamp: run.completedAt || Date.now(),
          sourceWorkspacePath: run.workspacePath,
        });
      placeConversation(wb, group, tab);
      model.automationPage = null;
      commit();
    },
    openSettings: (section, projectPath, target) => {
      const open = () => {
        leaveRailPages();
        model.settingsTarget = target ?? null;
        model.settingsOpen = true;
        if (section) model.settingsSection = section;
        if (projectPath !== undefined) model.settingsProjectPath = projectPath;
        commit();
      };
      if ((section && section !== model.settingsSection) || (section === 'project' && projectPath !== model.settingsProjectPath))
        leaveSettings(open);
      else open();
    },
    closeSettings: () => {
      if (!model.settingsOpen) return;
      leaveSettings(() => {
        model.settingsOpen = false;
        commit();
      });
    },
    openWorklogSource: async (route) => {
      if (!localPlugins()) throw new Error('仅可打开本机记录');
      if (route.kind === 'automation' && route.task && route.run) {
        const { run } = await AppService.readAutomationRun(route.run);
        if (run.automationId !== route.task) throw new Error('原自动化运行已失效');
        shellActions.openAutomations(route.task, route.run);
        return;
      }
      if (route.kind === 'orchestration' && route.run) {
        const source = await AppService.readOrchestration(route.run);
        if (route.task && !source.workers.some((w) => w.taskId === route.task))
          throw new Error('这个子任务已移除，日志摘录仍保留');
        shellActions.openOrchestration(route.run, route.task);
        return;
      }
      if (route.kind !== 'workbench' || !route.tab) throw new Error('记录来源不可用');
      let live = findChatTabById(route.tab);
      if (!live && route.message) {
        const entry = Object.values(model.entries).find((item) => {
          if (item.workspace.path !== route.path) return false;
          const closed = item.workbench.lastClosed;
          return closed?.kind === 'chat' && closed.id === route.tab;
        });
        if (entry && (entry === activeEntry() || ((await openProject(entry.workspace.path)) && entry === activeEntry()))) {
          const closed = entry.workbench.lastClosed;
          if (closed?.kind === 'chat' && closed.id === route.tab) reopenClosedTab();
        }
        // Reopened chats keep message IDs but receive a new tab ID.
        for (const item of Object.values(model.entries)) {
          if (item.workspace.path !== route.path) continue;
          const tab = allGroups(item.workbench.root)
            .flatMap((group) => group.tabs)
            .find((candidate) => candidate.kind === 'chat' && candidate.session.messages.some((m) => m.id === route.message));
          if (tab) {
            live = findChatTabById(tab.id);
            break;
          }
        }
      }
      if (live && live.entry.workspace.path === route.path) {
        if (live.entry !== activeEntry() && (!(await openProject(live.entry.workspace.path)) || live.entry !== activeEntry()))
          throw new Error('无法打开原会话的工作区或分支');
        leaveRailPages();
        activateTabFor(live.group.id, live.tab.id);
        commit();
        if (route.message) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          const pane = document.querySelector('[data-active-group] [data-native-chat-pane="' + CSS.escape(live.tab.id) + '"]');
          requestNativeChatMessageReveal(pane, route.message, { probe: false, focus: true });
        }
        return;
      }
      if (route.session) {
        const record =
          model.sessionHistory.find((row) => row.id === route.session) ??
          (await AppService.sessionHistoryDepth(1000)).find((row) => row.id === route.session);
        if (record && !trashedSessionLogs.has(sessionLogKey(record))) {
          leaveRailPages();
          await openSessionRecord(record);
          return;
        }
      }
      throw new Error('原会话已关闭或无法定位，日志摘录仍保留');
    },
    enablePluginProjectUpdates: (target) => {
      if (model.pluginPage === target && resolvePluginPage(getPlugins(), target)) target.projectUpdates = true;
    },
    switchPluginProject: async (from, path) => {
      const page = resolvePluginPage(getPlugins(), from);
      if (
        model.pluginPage !== from ||
        !page ||
        model.workspaceBusy ||
        model.gitBusy ||
        !model.workspace.recent.some((project) => project.path === path)
      )
        return false;
      if (path === model.workspace.path) return true;
      from.switching = !!from.projectUpdates;
      commit();
      try {
        // Retire the old grants through normal workspace selection. Opted-in
        // pages keep their document while the host binds a fresh project scope.
        const selection = { stillOpen: false };
        const changed = await openProject(path, () => {
          selection.stillOpen = model.pluginPage === from;
        });
        if (!changed || !selection.stillOpen || model.workspace.path !== path) return false;
        const route = fileRouteRequest;
        const stillCurrent = () => route === fileRouteRequest && !model.workspaceBusy && model.workspace.path === path;
        const snapshot = await refreshPlugins();
        if (!stillCurrent()) return false;
        if (!snapshot || snapshot.project !== path || !snapshot.identity) {
          notifyToast('项目已切换，未能读取新项目的插件权限，请重新打开插件。');
          return false;
        }
        const scope = { ...from.scope, project: path, epoch: snapshot.epoch, identity: snapshot.identity };
        const target = {
          panel: from.panel,
          scope,
          ...(from.projectUpdates ? { session: from.session, projectUpdates: true } : {}),
        };
        const install = snapshot.installed.find((i) => i.current.manifest.key === scope.key);
        if (!install || !resolvePluginPage(snapshot, target)) {
          notifyToast('项目已切换，原插件已更新或停用，请重新打开。');
          return false;
        }
        shellActions.openPluginPage(target);
        // Workers use the default trust policy when resuming in the new project.
        if (install.current.manifest.main && !install.running && model.pluginPage === target) {
          void ensureWorkerStarted(scope, install).catch((error) => {
            if (model.pluginPage === target) notifyToast(String(error));
          });
        }
        return true;
      } finally {
        delete from.switching;
        if (model.pluginPage === from && from.scope.project !== model.workspace.path) leaveRailPages();
        commit();
      }
    },
    openPluginPage: (target) =>
      leaveSettings(() => {
        if (target.scope.project !== model.workspace.path || !resolvePluginPage(getPlugins(), target)) return;
        if (
          model.pluginPage?.panel === target.panel &&
          model.pluginPage.scope.key === target.scope.key &&
          model.pluginPage.scope.project === target.scope.project &&
          model.pluginPage.scope.epoch === target.scope.epoch &&
          JSON.stringify(model.pluginPage.route) === JSON.stringify(target.route)
        )
          return;
        model.settingsOpen = false;
        model.automationPage = null;
        const pageIdentity = JSON.stringify([
          target.scope.project,
          target.scope.identity,
          target.scope.epoch,
          target.scope.key,
          target.scope.hash,
          target.panel,
        ]);
        target.session ??= pluginPageSessions.get(pageIdentity) ?? pageIdentity;
        pluginPageSessions.set(pageIdentity, target.session);
        if (pluginPageSessions.size > 64) pluginPageSessions.delete(pluginPageSessions.keys().next().value!);
        model.pluginPage = target;
        commit();
      }),
    guardPluginPageClose: (ask) => {
      const guard = { page: model.pluginPage, ask };
      pageCloseGuard = guard;
      return () => {
        if (pageCloseGuard === guard) pageCloseGuard = undefined;
      };
    },
    closePluginPage: (onClosed) => {
      const page = model.pluginPage;
      if (!page) return;
      const finish = () => {
        leaveRailPages();
        commit();
        if (typeof onClosed === 'function') onClosed();
      };
      // Only an explicit close ends a native session. Switching pages and
      // evicting a cached React view must leave the process available.
      if (pageCloseGuard?.page !== page) return finish();
      void pageCloseGuard.ask().then((accepted) => {
        if (!accepted || model.pluginPage !== page) return;
        // Forward navigation must not start a new process for the closed page.
        for (let i = navHistory.length - 1; i >= 0; i--) {
          const entry = navHistory[i]!;
          if ('plugin' in entry && page.session && entry.plugin.session === page.session) {
            navHistory.splice(i, 1);
            if (i <= navIndex) navIndex--;
          }
        }
        finish();
      });
    },
    returnToWorkspaces: (body = 'workspaces') =>
      leaveSettings(() => {
        model.settingsOpen = false;
        leaveRailPages();
        model.sidebarBody = body;
        shellActions.setSidebarOpen(true);
      }),
    setSettingsSection: (section, projectPath) => shellActions.openSettings(section, projectPath ?? null),
    setConfirmPinnedTabClose: (enabled) => {
      model.confirmPinnedTabClose = enabled;
      saveCurrentPreferences();
      commit();
    },
    setTabOrder: (order) => {
      model.tabOrder = order;
      saveCurrentPreferences();
      commit();
    },
    setPreviewTabs: (enabled) => {
      model.previewTabs = enabled;
      if (!enabled) {
        for (const entry of Object.values(model.entries)) {
          for (const group of allGroups(entry.workbench.root)) {
            for (const tab of group.tabs) if (tab.kind === 'file') delete tab.preview;
          }
        }
      }
      saveCurrentPreferences();
      commit();
    },
    setConfirmRunningClose: (enabled) => {
      model.confirmRunningClose = enabled;
      saveCurrentPreferences();
      commit();
    },
    setVoice: (patch) => {
      model.voice = voicePreferences({ ...model.voice, ...patch });
      saveCurrentPreferences();
      commit();
    },
    setShowContinueInTerminalButton: (enabled) => {
      model.showContinueInTerminalButton = enabled;
      saveCurrentPreferences();
      commit();
    },
    refreshAgents: () => {
      void checkAgentCLIs(true);
      void refreshModels();
    },
    updateCLI,
    setAgentPreferences: (next) => {
      const previous = model.agentPrefs;
      model.agentPrefs = readAgentPreferences(next);
      if (AGENT_ORDER.some((id) => previous.overrides[id].enabled !== model.agentPrefs.overrides[id].enabled)) {
        if (!model.agentPrefs.overrides[model.defaultAgent].enabled) {
          model.defaultAgent =
            model.available.find((id) => model.agentPrefs.overrides[id].enabled) ??
            AGENT_ORDER.find((id) => model.agentPrefs.overrides[id].enabled) ??
            'pi';
        }
        syncAvailableAgents(false);
      }
      if (!saveCurrentPreferences()) setToastInternal('无法保存智能体设置');
      if (previous.checkUpdates !== next.checkUpdates) void checkAgentCLIs();
      commit();
    },
    setDefaultAgent: (agent) => {
      if (!AGENT_ORDER.includes(agent) || !model.agentPrefs.overrides[agent].enabled) return;
      model.defaultAgent = agent;
      saveCurrentPreferences();
      commit();
    },
    openTerminalTab: (options) =>
      leaveSettings(() => {
        const workbench = activeWorkbench();
        const groupId = options?.groupId ?? workbench.activeGroupId;
        const group = findGroup(workbench.root, groupId) ?? firstGroup(workbench.root);
        if (!group) return;
        const tab = newTerminalTab(options);
        placeConversation(workbench, group, tab);
        model.settingsOpen = false;
        model.automationPage = null;
        model.pluginPage = null;
        commit();
      }),
    updateTerminalPane: (paneId, patch) => {
      for (const entry of Object.values(model.entries)) {
        for (const group of allGroups(entry.workbench.root)) {
          for (const tab of group.tabs) {
            if (tab.kind !== 'terminal' || tab.pane.id !== paneId) continue;
            const pane = tab.pane;
            Object.assign(pane, patch);
            if (patch.ptyId) delete pane.inheritCwdFrom;
            if (patch.command !== undefined) tab.command = patch.command;
            commit();
            return;
          }
        }
      }
    },
    continueInTerminal: async ({ workspacePath, agent, sessionId, agentSession, model: modelId }) => {
      const targetPath = workspacePath ?? model.workspace.path;
      let resolvedCommand = '';
      if (isMyGo()) {
        try {
          const result = await AppService.continueInTerminal({
            workspacePath: targetPath,
            agent,
            sessionId: sessionId ?? '',
            ...(agentSession ? { agentSession } : {}),
            model: modelId ?? '',
          });
          resolvedCommand = result.command;
        } catch {
          // TerminalPane will surface any concrete start error directly in the embedded tab.
        }
      }
      shellActions.openTerminalTab({
        workspacePath: targetPath,
        agent,
        ...(sessionId ? { sessionId } : {}),
        ...(agentSession ? { agentSession } : {}),
        ...(modelId ? { model: modelId } : {}),
        ...(resolvedCommand ? { command: resolvedCommand } : {}),
      });
    },
    markAgentRead: (tabId, read) => {
      const target = findChatTabById(tabId);
      if (!target || !!target.session.hasUnreadReply === !read) return;
      target.session.hasUnreadReply = !read;
      commit();
    },
    sleepWorkspace: (path) => {
      let closed = 0;
      for (const entry of Object.values(model.entries)) {
        if (entry.workspace.path !== path) continue;
        const workbench = entry.workbench;
        for (const group of allGroups(workbench.root)) {
          // Sleeping a structured chat releases its turn and hides its activity.
          // Keep the actual tab, queue, draft and attachments local to this window.
          for (const tab of group.tabs)
            if (tab.kind === 'chat' && !sleepingChats.has(tab.session)) {
              stopSession(tab.id, tab.session);
              sleepingChats.add(tab.session);
              workbench.sleeping = true;
              closed++;
            }
          const terminalIds = group.tabs.filter((tab) => tab.kind === 'terminal').map((tab) => tab.id);
          if (terminalIds.length === 0) continue;
          for (const tabId of terminalIds) {
            const tab = group.tabs.find((row) => row.id === tabId);
            if (tab?.kind === 'terminal') closeTerminalProcesses(tab);
          }
          workbench.sleeping = true;
          closed += terminalIds.length;
          updateGroupAfterClose(
            workbench,
            group,
            group.tabs.filter((tab) => !terminalIds.includes(tab.id)),
          );
        }
      }
      if (closed > 0) commit();
      return closed;
    },
    notifyToast,
    dismissToast: () => {
      clearToast();
      commit();
    },
    undoToast: (id) => {
      if (model.toast?.id !== id || !toastUndo) return;
      const { run } = toastUndo;
      clearToast();
      run();
      commit();
    },
  };

  function getBound(groupId: string, tabId: string): { state: ChatState; actions: ChatActions } | null {
    const entry = groupOwner(groupId);
    if (!entry) return null;
    const workbench = entry.workbench;
    const group = findGroup(workbench.root, groupId);
    if (!group) return null;
    const tab = group.tabs.find((row) => row.id === tabId);
    if (!tab || tab.kind !== 'chat') return null;
    const session = tab.session;
    return {
      state: {
        ...session,
        theme: pluginTheme ?? model.theme,
        workspace: entry.workspace,
        workspaceBusy: model.workspaceBusy,
        catalogBusy: model.catalogBusy,
        catalogWarning: model.catalogWarning,
        agents: normalizedAgents(session),
        available: model.available,
        workspaceLocked: workspaceHasActivity(entry.workspace.path),
        anyChatActive: shellSnapshot.anyChatActive,
        groupId,
        tabId: tab.id,
        isActiveGroup: shellSnapshot.activeGroupId === groupId,
        paneCount: shellSnapshot.paneCount,
        groupTabCount: group.tabs.length,
        canSplit: splitOptions(grid, groupId),
        tabPinned: tab.pinned === true,
        isExpanded: expandedGroupId === groupId,
      },
      actions: getActions(groupId),
    };
  }

  return {
    shellActions,
    shellSnapshot: () => shellSnapshot,
    resizeSidebars(next: SidebarViewport) {
      if (sameFields(sidebarViewport, next)) return;
      sidebarViewport = next;
      // A commit dialog is portalled from the right panel. Do not discard its draft on resize.
      if (document.querySelector('[data-commit-generation-dialog]')) sidebarPriority = 'right';
      publishSidebarLayout();
    },
    sidebarSize: (side: 'left' | 'right') => sidebarSizes[side],
    subscribeSidebarSizes(listener: () => void) {
      sidebarSizeListeners.add(listener);
      return () => {
        sidebarSizeListeners.delete(listener);
      };
    },
    loadLineStats(workspace: Workspace, signal: AbortSignal) {
      if (!workspace.lineStatsPending || isRemote || workspace !== model.workspace) return;
      void AppService.workspaceChangeStats
        .with({ signal })(workspace.path, workspace.branch, workspace.detached)
        .then((changes) => {
          if (signal.aborted || model.workspace !== workspace || model.gitBusy || model.workspaceBusy) return;
          // A fresh status may have seen a different checkout. Only merge the
          // counts, never replace file identities used for write operations.
          if (
            changes.length !== workspace.changes.length ||
            changes.some((change, i) => {
              const old = workspace.changes[i]!;
              return (
                change.path !== old.path ||
                change.oldPath !== old.oldPath ||
                change.staged !== old.staged ||
                change.status !== old.status ||
                change.conflict !== old.conflict
              );
            })
          )
            return;
          const enriched = workspace.changes.map((old, i) => ({
            ...old,
            added: changes[i]!.added,
            removed: changes[i]!.removed,
          }));
          applyWorkspaceSelection({ ...workspace, lineStatsPending: false, changes: enriched });
          commit();
        })
        .catch(() => {
          /* The normal change list remains usable. Refresh or reopen to retry. */
        });
    },
    windowCloseTargets: () => {
      const files: (FileTabState & { draft: string })[] = [];
      const terminals: string[] = [];
      let chat = false;
      for (const entry of Object.values(model.entries)) {
        for (const group of allGroups(entry.workbench.root)) {
          for (const tab of group.tabs) {
            if (isDirtyFileTab(tab)) files.push(tab);
            if (!model.confirmRunningClose) continue;
            if (tab.kind === 'chat' && (tab.session.isWorking || tab.session.queue.length)) chat = true;
            if (tab.kind === 'terminal' && tab.pane.ptyId && tab.pane.status === 'running') terminals.push(tab.pane.ptyId);
          }
        }
      }
      return { files, chat, terminals };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getBound,
    localSubscription(groupId: string, tabId: string) {
      const group = shellSnapshot.paneGroups.get(groupId)?.group;
      const tab = group?.tabs.find((item) => item.id === tabId);
      return tab?.kind === 'chat' ? channels(tab.session) : undefined;
    },
    initialize() {
      mobileContinuationsActive = true;
      const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
      const onColorSchemeChange = () => {
        if (model.themeMode !== 'system') return;
        const theme = colorScheme.matches ? 'dark' : 'light';
        if (model.theme === theme) return;
        model.theme = theme;
        commit();
      };
      colorScheme.addEventListener('change', onColorSchemeChange);
      onColorSchemeChange();
      const onReconnect = () => {
        if (anyActivity()) {
          void restoreRemoteTasks();
          if (model.workspace.path) loadWorkspaceDetails(model.workspace);
        } else void refreshWorkspace();
        void refreshModels();
        void checkAgentCLIs();
        void refreshSessionHistory();
      };
      if (isRemote) window.addEventListener('work:reconnected', onReconnect);
      // Let the first input and model catalog paint before spawning CLI version checks.
      let initialCheckPending = false;
      const firstCLI = window.setTimeout(() => {
        initialCheckPending = document.hidden;
        if (!initialCheckPending && !model.cliChecking) void checkAgentCLIs();
      }, 1200);
      const cliTimer = window.setInterval(
        () => {
          if (model.agentPrefs.checkUpdates && !document.hidden && !model.cliChecking) void checkAgentCLIs();
        },
        60 * 60 * 1000,
      );
      void refreshWorkspace();
      void refreshModels();
      void refreshSessionHistory(undefined, false, true);
      const refresh = () => {
        void restoreMobileContinuations();
        if (!document.hidden && !model.settingsOpen && !model.automationPage && !model.pluginPage) {
          const selected = resolveSession(activeWorkbench().activeGroupId);
          if (selected?.session.hasUnreadReply) shellActions.markAgentRead(selected.tabId, true);
        }
        void refreshFocusedWorkspace();
      };
      const mobileContinuationsTimer = !isRemote ? window.setInterval(() => void restoreMobileContinuations(), 1000) : undefined;
      const media = window.matchMedia('(max-width: 760px)');
      let wasNarrow = media.matches;
      const compact = window.matchMedia('(max-width: 1179px)');
      let wasCompact = compact.matches;
      // A portal still belongs to the sidebar. Unmounting it on resize would
      // throw away the in-progress template, parameters and selected scope.
      const mayCollapseRight = () => model.rightSidebarOpen && !document.querySelector('[data-commit-generation-dialog]');
      const onCompactChange = () => {
        if (compact.matches && !wasCompact && mayCollapseRight()) {
          model.rightSidebarOpen = false;
          commit();
        }
        wasCompact = compact.matches;
      };
      const onMediaChange = () => {
        if (media.matches && !wasNarrow) {
          let changed = false;
          if (model.sidebarOpen) {
            model.sidebarOpen = false;
            changed = true;
          }
          if (mayCollapseRight()) {
            model.rightSidebarOpen = false;
            changed = true;
          }
          if (changed) commit();
        }
        wasNarrow = media.matches;
      };
      const onKeyDown = (event: KeyboardEvent) => {
        const action = shortcutAction(event);
        if (!action || model.orchestration || terminalOwnsShortcut(event, action) || shortcutCovered()) return;
        const target = event.target instanceof Element ? event.target : null;
        if (action === 'open-settings') {
          event.preventDefault();
          if (model.settingsOpen) shellActions.closeSettings();
          else shellActions.openSettings();
          return;
        }
        if (model.settingsOpen) return;
        const editing = target?.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]',
        );
        const prompt = target?.closest('[data-native-chat-prompt-editor]');
        if (editing && !prompt && !target?.closest('.xterm, .monaco-editor textarea.inputarea')) return;
        const page = model.automationPage || model.pluginPage;
        if (action === 'toggle-left') {
          event.preventDefault();
          if (page) shellActions.returnToWorkspaces();
          else shellActions.toggleSidebar();
          return;
        }
        if (action === 'history-back' || action === 'history-forward') {
          if (editing && !target?.closest('.xterm')) return;
          event.preventDefault();
          navigateHistory(action === 'history-back' ? -1 : 1);
          return;
        }
        if (page || shellSnapshot.workspaceView !== 'workspace') return;
        if (action === 'toggle-right') {
          event.preventDefault();
          shellActions.toggleRightSidebar();
        } else if (
          action === 'show-files' ||
          action === 'show-changes' ||
          action === 'show-history' ||
          action === 'show-search' ||
          action === 'show-search-panel'
        ) {
          event.preventDefault();
          if (action === 'show-files' || action === 'show-search') {
            if (action === 'show-search') requestExplorerFind(model.workspace, event.target);
            showExplorer();
            return;
          }
          shellActions.setRightSidebarTab(
            action === 'show-changes' ? 'changes' : action === 'show-history' ? 'ai-vault' : 'search',
          );
          if (!shellSnapshot.rightSidebarOpen) shellActions.setRightSidebarOpen(true);
        } else if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') {
          if (target && target !== document.body && !target.closest('[data-native-chat-root]')) return;
          const wb = activeWorkbench();
          const group = findGroup(wb.root, wb.activeGroupId);
          if (group?.tabs.find((t) => t.id === group.activeTabId)?.kind !== 'chat') return;
          event.preventDefault();
          shellActions.setChatFontSize(action === 'zoom-reset' ? 'reset' : action === 'zoom-in' ? 'increase' : 'decrease');
        }
      };
      // Adopt a peer's replacement only if this inactive editor still shows
      // the exact revision that was removed. Unrelated and concurrent edits
      // stay separate, including drafts that share a workspace or thread.
      const onDraftStorage = (event: StorageEvent) => {
        if (!event.key?.startsWith(draftPrefix) || event.newValue !== null || !event.oldValue || drafts.hasPending()) return;
        const session = resolveSession(activeWorkbench().activeGroupId)?.session;
        if (
          !session ||
          session.isWorking ||
          session.attachments.length ||
          session.replyTarget ||
          session.editingQueueId ||
          session.pickedSkills.length
        )
          return;
        const target = draftTargets.get(session);
        if (!target || target.revision !== event.key || target.scope !== model.activeKey) return;
        if (document.hasFocus() && document.activeElement?.closest('[data-native-chat-prompt-editor]')) return;
        try {
          if (JSON.parse(event.oldValue)?.text !== session.draft) return;
        } catch {
          return;
        }
        const replacement = savedDrafts
          .load(model.workspace.path, model.activeKey)
          .find(
            (item) =>
              item.id === target.id &&
              item.agent === target.agent &&
              item.source === target.source &&
              item.revision !== target.revision,
          );
        if (!replacement) return;
        const { text, ...next } = replacement;
        draftTargets.set(session, next);
        session.draft = text;
        session.draftVersion++;
        channels(session).pane.notify();
      };
      // Include conversations with confirmed edits in the existing desktop
      // cache. Patches live exclusively in SQLite, outside the 80-row tail.
      const offChanges =
        isMyGo() && !isRemote
          ? events.chatChangesChanged.on(({ path, conversationId }) => {
              for (const entry of Object.values(model.entries)) {
                if (entry.workspace.path !== path) continue;
                for (const group of allGroups(entry.workbench.root)) {
                  for (const tab of group.tabs) {
                    if (tab.kind !== 'chat' || tab.session.changeId !== conversationId || tab.session.hasChangeHistory) continue;
                    tab.session.hasChangeHistory = true;
                    if (nativeSaveTimer === undefined) nativeSaveTimer = window.setTimeout(saveNativeConversations, 200);
                  }
                }
              }
            })
          : undefined;
      const flushPending = () => {
        drafts.flush();
        snapshots.flushAll();
        for (const stream of streams.values()) stream.flush();
        saveNativeConversations();
      };
      const onVisibility = () => {
        if (document.hidden) flushPending();
        else if (initialCheckPending) {
          initialCheckPending = false;
          if (!model.cliChecking) void checkAgentCLIs();
        }
      };
      window.addEventListener('storage', onDraftStorage);
      window.addEventListener('blur', flushPending);
      window.addEventListener('pagehide', flushPending);
      window.addEventListener('beforeunload', flushPending);
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('focus', refresh);
      media.addEventListener('change', onMediaChange);
      compact.addEventListener('change', onCompactChange);
      const removeWorkbenchKeys = listenForWorkbenchKeys(onKeyDown);
      const unsubscribePages = subscribePlugins(() => {
        // Drop stale entries as soon as the live plugin registry changes.
        const snapshot = getPlugins();
        const previousLength = navHistory.length;
        for (const [id, group] of pluginGroups) {
          if (group.pluginTask && !resolvePluginPage(snapshot, group.pluginTask.task.page)) detachPluginTask(id);
        }
        if (model.pluginPage && !model.pluginPage.switching && !resolvePluginPage(snapshot, model.pluginPage)) leaveRailPages();
        for (let i = navHistory.length - 1; i >= 0; i--) {
          const entry = navHistory[i]!;
          if ('plugin' in entry && !resolvePluginPage(snapshot, entry.plugin)) {
            navHistory.splice(i, 1);
            if (navIndex >= i) navIndex--;
          }
        }
        if (previousLength !== navHistory.length || model.pluginPage !== shellSnapshot.pluginPage) commit();
      });
      return () => {
        mobileContinuationsActive = false;
        unsubscribePages();
        offChanges?.();
        colorScheme.removeEventListener('change', onColorSchemeChange);
        remoteRevision++;
        cliCheck?.abort();
        window.clearTimeout(firstCLI);
        window.clearInterval(cliTimer);
        window.clearInterval(mobileContinuationsTimer);
        window.removeEventListener('work:reconnected', onReconnect);
        window.removeEventListener('storage', onDraftStorage);
        window.removeEventListener('blur', flushPending);
        window.removeEventListener('pagehide', flushPending);
        window.removeEventListener('beforeunload', flushPending);
        document.removeEventListener('visibilitychange', onVisibility);
        flushPending();
        streams.clear();
        window.removeEventListener('focus', refresh);
        media.removeEventListener('change', onMediaChange);
        compact.removeEventListener('change', onCompactChange);
        removeWorkbenchKeys();
        load?.abort();
        workspaceRequest += 1;
        model.workspaceBusy = false;
        stopWorkspaceDetails();
        if (toastTimer !== undefined) window.clearTimeout(toastTimer);
        for (const timer of drainTimerByTab.values()) window.clearTimeout(timer);
        drainTimerByTab.clear();
        for (const controller of turnByTab.values()) controller.abort();
        turnByTab.clear();
      };
    },
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;

const StoreContext = createContext<ChatStore | null>(null);
const TranscriptContext = createContext<NonNullable<ReturnType<ChatStore['localSubscription']>>['transcript'] | null>(null);
const ChatContext = createContext<{ state: ChatState; actions: ChatActions } | null>(null);

function SaveAfterPause({ tab, delay, save }: { tab: FileTabState; delay: number; save: ShellActions['saveFile'] }) {
  const { id, draft, saveError, diskChange, reloading, readOnly, saving, moving } = tab;
  useEffect(() => {
    if (readOnly || saving || moving || draft === undefined || saveError || diskChange || reloading) return;
    const timer = window.setTimeout(() => void save(id), delay);
    return () => window.clearTimeout(timer);
  }, [id, draft, saveError, diskChange, reloading, readOnly, saving, moving, delay, save]);
  return null;
}

function EditorAutoSave({ shell, save }: { shell: ShellState; save: ShellActions['saveFile'] }) {
  const { autoSave, delay } = useEditorPreferences();
  if (!autoSave || shell.workspaceBusy || shell.dirtyFileClose || shell.bulkTabClose) return null;
  return [...shell.paneGroups.values()].flatMap(({ group }) =>
    group.tabs.filter(isDirtyFileTab).map((tab) => <SaveAfterPause key={tab.id} tab={tab} delay={delay} save={save} />),
  );
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createChatStore);
  const shell = useSyncExternalStore(store.subscribe, store.shellSnapshot);
  // Skip a full placeholder render when the local selection is already
  // available. Slow workspaces still get the normal navigation shell.
  const starting = !isRemote && shell.workspaceView === 'starting';
  const [showShell, setShowShell] = useState(false);
  useEffect(() => {
    if (!starting) return;
    const timer = window.setTimeout(() => setShowShell(true), 80);
    return () => window.clearTimeout(timer);
  }, [starting]);
  const runningNotebook = useRunningNotebooks();
  const targets = store.windowCloseTargets();
  const needsLineStats =
    !!shell.workspace.lineStatsPending &&
    !shell.workspaceBusy &&
    !shell.workspaceDetailsBusy &&
    !shell.gitBusy &&
    !shell.settingsOpen &&
    !shell.automationPage &&
    !shell.pluginPage &&
    ((shell.rightSidebarOpen && shell.rightSidebarTab === 'changes') ||
      allGroups(shell.root).some((group) =>
        group.tabs.some(
          (tab) =>
            tab.id === group.activeTabId &&
            tab.kind === 'file' &&
            (tab.gitView?.kind === 'changes' || tab.gitView?.kind === 'file'),
        ),
      ));
  useEffect(() => {
    if (!needsLineStats) return;
    const controller = new AbortController();
    store.loadLineStats(shell.workspace, controller.signal);
    return () => controller.abort();
  }, [store, needsLineStats, shell.workspace]);
  const closing = useEditorClose(
    { ...targets, running: targets.chat || (shell.confirmRunningClose && runningNotebook) },
    store.shellActions,
  );
  const [{ autoHide }] = useRailPreferences();
  const [{ side }] = useSidebarPreferences('work:activity-bar', activityPreferences);
  useLayoutEffect(() => {
    const resize = () => store.resizeSidebars({ width: window.innerWidth, rail: autoHide ? 0 : 40, activity: side ? 40 : 0 });
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [store, autoHide, side]);
  useEffect(() => store.initialize(), [store]);
  // Plugin frames read the computed palette in a passive effect. Apply the
  // document theme first so an open iframe never receives the previous colors.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', shell.theme === 'dark');
    document.documentElement.style.colorScheme = shell.theme;
  }, [shell.theme]);
  return (
    <StoreContext.Provider value={store}>
      {closing ?? <EditorAutoSave shell={shell} save={store.shellActions.saveFile} />}
      {(!starting || showShell) && children}
    </StoreContext.Provider>
  );
}

function useChatStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error('无法读取工作区状态');
  return store;
}

export function useShellActions() {
  return useChatStore().shellActions;
}

export function useSidebarSize(side: 'left' | 'right') {
  const store = useChatStore();
  const read = useMemo(() => () => store.sidebarSize(side), [store, side]);
  return useSyncExternalStore(store.subscribeSidebarSizes, read);
}

const PaneContext = createContext<string | null>(null);
export function PaneScope({ groupId, children }: { groupId: string; children: ReactNode }) {
  return <PaneContext.Provider value={groupId}>{children}</PaneContext.Provider>;
}

function scopedShell(shell: ShellState, id: string | null) {
  const pane = id && shell.paneGroups.get(id);
  return pane && pane.workspace !== shell.workspace ? { ...shell, workspace: pane.workspace, root: pane.root } : shell;
}

export function useShell() {
  const store = useChatStore();
  const shell = useSyncExternalStore(store.subscribe, store.shellSnapshot);
  return { shell: scopedShell(shell, useContext(PaneContext)), actions: store.shellActions };
}

// useSyncExternalStore needs a stable snapshot until a subscribed field changes.
function shellFieldReader<K extends Exclude<keyof ShellState, 'root'>>(store: ChatStore, key: string, pane: string | null) {
  const fields = key.split(',') as K[];
  let last: Pick<ShellState, K> | undefined;
  return () => {
    const next = scopedShell(store.shellSnapshot(), pane);
    if (last && fields.every((field) => Object.is(last![field], next[field]))) return last;
    const selected = {} as Pick<ShellState, K>;
    for (const field of fields) selected[field] = next[field];
    last = selected;
    return selected;
  };
}

// Use immutable fields only. The workbench tree is edited in place and is
// deliberately excluded so that a file/tab mutation cannot be missed.
export function useShellFields<K extends Exclude<keyof ShellState, 'root'>>(...keys: K[]) {
  const store = useChatStore();
  const key = keys.join(',');
  const pane = useContext(PaneContext);
  const read = useMemo(() => shellFieldReader<K>(store, key, pane), [store, key, pane]);
  const shell = useSyncExternalStore(store.subscribe, read);
  return { shell, actions: store.shellActions };
}

const ignoreStream = () => () => {};
const noRevision = () => 0;
export function BoundChat({ groupId, tabId, children }: { groupId: string; tabId: string; children: ReactNode }) {
  const store = useChatStore();
  useSyncExternalStore(store.subscribe, store.shellSnapshot);
  // Session objects may be replaced under a restored tab id.
  const subscription = store.localSubscription(groupId, tabId);
  useSyncExternalStore(subscription?.pane.subscribe ?? ignoreStream, subscription?.pane.snapshot ?? noRevision);
  const bound = store.getBound(groupId, tabId);
  if (!bound || !subscription) return null;
  return (
    <TranscriptContext.Provider value={subscription.transcript}>
      <ChatContext.Provider value={bound}>{children}</ChatContext.Provider>
    </TranscriptContext.Provider>
  );
}

export function useOptionalChat() {
  return useContext(ChatContext);
}

export function useChat() {
  const value = useOptionalChat();
  if (!value) throw new Error('无法读取聊天状态');
  return value;
}

const noMessages: readonly ChatMessage[] = [];
export function useTranscriptMessages(enabled: boolean, initial: readonly ChatMessage[] = noMessages) {
  const source = useContext(TranscriptContext);
  if (!source) throw new Error('无法读取聊天状态');
  return useSyncExternalStore<readonly ChatMessage[]>(
    enabled ? source.subscribe : ignoreStream,
    enabled ? source.snapshot : () => initial,
  );
}

/** An independent session for host templates; never borrows a workbench tab's actions or persistence. */
export function externalChatState(shell: Pick<ShellState, 'theme'>, tabId: string): ChatState {
  const selections = perAgent(() => ({ model: '' }));
  return {
    ...emptyConversation(),
    theme: shell.theme,
    workspace: emptyWorkspace(),
    workspaceBusy: false,
    catalogBusy: false,
    catalogWarning: '',
    available: [],
    agents: perAgent((id) => agentDefinition(id, [], selections[id])),
    selections,
    permissions: perAgent(() => 'ask' as PermissionMode),
    activeAgent: 'pi',
    pendingSwitch: null,
    switching: false,
    isWorking: false,
    isStopping: false,
    queue: [],
    editingQueueId: null,
    pendingOptionIds: [],
    pickerRequest: null,
    notices: [],
    suggestionIndex: 0,
    draftVersion: 0,
    workspaceLocked: false,
    anyChatActive: false,
    groupId: tabId,
    tabId,
    isActiveGroup: true,
    paneCount: 1,
    groupTabCount: 1,
    canSplit: { row: false, column: false },
    tabPinned: true,
    isExpanded: false,
    findOpen: false,
    findQuery: '',
    revealLatestVersion: 0,
    mcpTrayOpen: false,
    mcpTrayOpens: 0,
    sourceSessionId: null,
    externalSendBlock: null,
  };
}

export function ExternalChat({ state, actions, children }: { state: ChatState; actions: ChatActions; children: ReactNode }) {
  const messages = state.messages;
  const transcript = useMemo(() => ({ subscribe: ignoreStream, snapshot: () => messages, notify: () => {} }), [messages]);
  return (
    <TranscriptContext.Provider value={transcript}>
      <ChatContext.Provider value={{ state, actions }}>{children}</ChatContext.Provider>
    </TranscriptContext.Provider>
  );
}
