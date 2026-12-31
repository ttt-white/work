import { ChatChangeBar } from '../../chat/components/chat-change-bar';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { useChatExtension } from '../../chat/lib/chat-extension';
import { ReplyStrip } from './composer-reply';
import { retryableDialog, retryableLazy } from '../../../shared/components/retryable-lazy';
import { Button } from '@/chat/ui/button';
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, computePosition, offset, size } from '@floating-ui/dom';
import { FileTypeIcon } from '../../files/components/file-type-icon';
import { Package, LoaderCircle, RotateCcw } from 'lucide-react';

import { ComposerActions, DictationIndicator } from '@/chat/features/composer/components/composer-actions';
import { TurnApprovalCard } from '@/chat/features/transcript/components/turn-approval-card';
import { useComposerDictation } from '@/chat/features/composer/lib/use-composer-dictation';
import { ComposerNotices } from './composer-notices';
import { applyMarkdownKeyEdit, completePrompt, PromptEditor } from '@/chat/features/composer/components/prompt-editor';
import { promptLeafText } from '@/chat/features/composer/lib/prompt-document';
import type { MarkdownKey } from '@/chat/features/markdown/lib/markdown-line-edits';
import {
  mentionHistoryFor,
  rankMentionFiles,
  rememberMentionFile,
  withFolderPaths,
} from '@/chat/features/composer/lib/mention-files';
import { WorkspaceBar } from '@/chat/features/workspace/components/workspace-bar';
import {
  slashItems,
  slashTrigger,
  completeSlash,
  preferredIndex,
  scopeLabel,
  type PickedSkill,
  type SlashItem,
  type SlashTrigger,
} from '@/chat/features/composer/lib/slash-picker';
import { pluginSlashRows, usePlugins } from '../../../plugins/client';
import { useSlashCatalog } from '@/chat/features/composer/lib/use-slash-catalog';
import { useSteerChordPreview } from '@/chat/features/composer/lib/steer-chord-preview';
import { useChat } from '@/chat/store';
import { cn } from '@/lib/class-names';

const SessionHistoryDialog = retryableDialog('历史会话', async () => ({
  default: (await import('../../sidebar/components/right-sidebar-ai-vault')).SessionHistoryDialog,
}));
const ComposerAttachments = retryableLazy('附件', async () => ({
  default: (await import('./composer-chrome')).ComposerAttachments,
}));
const ComposerQueue = retryableLazy('待发送消息', async () => ({ default: (await import('./composer-chrome')).ComposerQueue }));

const NativeChatMcpTray = retryableLazy('MCP 面板', async () => ({
  default: (await import('../../settings/components/mcp-tray')).NativeChatMcpTray,
}));

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

type MentionItem = {
  kind: 'file';
  id: string;
  path: string;
};

type PickerItem = SlashItem | MentionItem;
type PickerSelection = { id?: string | undefined; source: 'reset' | 'pointer' | 'keyboard' };
const initialPickerSelection: PickerSelection = { source: 'reset' };

type Autocomplete =
  | { mode: 'none' }
  | ({ mode: 'slash'; items: SlashItem[] } & SlashTrigger)
  | {
      mode: 'mention';
      query: string;
      start: number;
      triggerKey: string;
      items: MentionItem[];
    };

// CJK prose often has no spaces around `@`; keep word-internal @ in emails, package versions and paths literal.
const MENTION_TRIGGER =
  /(?<![^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー，。！？、：；（）【】《》「」『』“”‘’…—])@/gu;

/** First `@` of the whitespace-free run containing the caret, if it is a mention trigger. */
function mentionTriggerStart(before: string): number {
  const whitespace = /\s\S*$/.exec(before);
  const runStart = whitespace ? whitespace.index + 1 : 0;
  const text = before.slice(runStart);
  for (const match of text.matchAll(MENTION_TRIGGER)) {
    return runStart + (match.index ?? 0);
  }
  return -1;
}

function mentionLead(draft: string, from: number): string {
  // Agents only read `@path` after whitespace, so a reference picked right after unspaced CJK prose gets a space.
  return from > 0 && !/\s/.test(draft[from - 1] ?? '') ? ' ' : '';
}

/** Orca's file reference formatting: quote paths that would otherwise read as two words or an email. */
function formatFileReference(path: string): string {
  if (!/[\s@]/.test(path) && !/^["']/.test(path)) {
    return `@${path}`;
  }
  if (!path.includes('"')) {
    return `@"${path}"`;
  }
  if (!path.includes("'")) {
    return `@'${path}'`;
  }
  return `@"${path.replace(/"/g, '\\"')}"`;
}

function deriveMention(
  before: string,
  files: readonly string[],
  workspacePath: string,
  dismissedKey: string | null,
): Autocomplete {
  const start = mentionTriggerStart(before);
  if (start !== -1) {
    const query = before.slice(start + 1);
    const triggerKey = `@:${start}`;
    const items =
      dismissedKey === triggerKey
        ? []
        : rankMentionFiles(query, files, mentionHistoryFor(workspacePath)).map<MentionItem>((path) => ({
            kind: 'file',
            id: `file:${path}`,
            path,
          }));
    return { mode: 'mention', query, start, triggerKey, items };
  }
  return { mode: 'none' };
}

function editReplacesTriggerToken(previous: string, next: string, triggerKey: string): boolean {
  const triggerPosition = Number.parseInt(triggerKey.slice(triggerKey.indexOf(':') + 1), 10);
  if (!Number.isFinite(triggerPosition) || previous === next) {
    return false;
  }
  let commonPrefix = 0;
  const maxPrefix = Math.min(previous.length, next.length);
  while (commonPrefix < maxPrefix && previous[commonPrefix] === next[commonPrefix]) {
    commonPrefix += 1;
  }
  let commonSuffix = 0;
  while (
    commonSuffix < previous.length - commonPrefix &&
    commonSuffix < next.length - commonPrefix &&
    previous[previous.length - 1 - commonSuffix] === next[next.length - 1 - commonSuffix]
  ) {
    commonSuffix += 1;
  }
  const removed = previous.length - commonPrefix - commonSuffix;
  const inserted = next.length - commonPrefix - commonSuffix;
  if (removed === 0 || inserted === 0) {
    return false;
  }
  let tokenEnd = triggerPosition + 1;
  while (tokenEnd < previous.length && !/\s/.test(previous[tokenEnd] ?? '')) {
    tokenEnd += 1;
  }
  return commonPrefix < tokenEnd && previous.length - commonSuffix > triggerPosition;
}

function splitTrailingSegment(path: string): { directory: string; filename: string } {
  const from = path.length - 2;
  const separatorIndex = Math.max(path.lastIndexOf('/', from), path.lastIndexOf('\\', from));
  return separatorIndex === -1
    ? { directory: '', filename: path }
    : { directory: path.slice(0, separatorIndex + 1), filename: path.slice(separatorIndex + 1) };
}

function FilenameFirstPath({ path }: { path: string }) {
  const { directory, filename } = splitTrailingSegment(path);
  return (
    <>
      <span className="max-w-full min-w-0 shrink-0 truncate">{filename}</span>
      {directory ? <span className="text-muted-foreground/70 min-w-0 truncate">{directory}</span> : null}
    </>
  );
}

function AutocompletePanel({
  anchorRef,
  mode,
  grouped,
  status,
  onRetry,
  items,
  activeIndex,
  selectionSource,
  listboxId,
  emptyText,
  onPick,
  onHover,
}: {
  anchorRef: RefObject<HTMLDivElement | null>;
  mode: 'slash' | 'mention';
  grouped: boolean;
  status: 'ready' | 'loading' | 'error';
  onRetry: () => void;
  items: readonly PickerItem[];
  activeIndex: number;
  selectionSource: PickerSelection['source'];
  listboxId: string;
  emptyText: string;
  onPick: (item: PickerItem) => void;
  onHover: (index: number) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setPortalTarget(anchorRef.current?.closest<HTMLElement>('.native-chat-appearance') ?? document.body);
  }, [anchorRef]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || selectionSource === 'pointer') return;
    if (selectionSource === 'reset' && activeIndex === 0) {
      panel.scrollTop = 0;
      return;
    }
    const item = activeItemRef.current;
    if (!item) return;
    // Only reveal keyboard selections, and never scroll the composer or transcript ancestors.
    const viewportTop = panel.getBoundingClientRect().top + panel.clientTop;
    const viewportBottom = viewportTop + panel.clientHeight;
    const row = item.getBoundingClientRect();
    if (row.top < viewportTop) panel.scrollTop += Math.floor(row.top - viewportTop);
    else if (row.bottom > viewportBottom) panel.scrollTop += Math.ceil(row.bottom - viewportBottom);
  }, [activeIndex, items, selectionSource, portalTarget]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    let updateId = 0;
    const update = () => {
      const id = ++updateId;
      void computePosition(anchor, panel, {
        strategy: 'fixed',
        placement: 'top-start',
        middleware: [
          offset(4),
          size({
            padding: 8,
            apply({ rects, availableHeight }) {
              if (id !== updateId) return;
              panel.style.width = `${rects.reference.width}px`;
              panel.style.maxHeight = `min(calc(var(--spacing) * 72), ${Math.max(0, availableHeight)}px)`;
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (id !== updateId) return;
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
        panel.setAttribute('data-positioned', '');
      });
    };
    const cleanup = autoUpdate(anchor, panel, update);
    return () => {
      updateId++;
      cleanup();
    };
  }, [anchorRef, portalTarget]);

  if (!portalTarget) {
    return null;
  }

  const slashBase =
    'flex w-full cursor-pointer items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-left text-sm';
  const slashHover = 'hover:bg-accent hover:text-accent-foreground hover:[--muted-foreground:var(--accent-foreground)]';
  const slashActive = 'border-border bg-accent text-accent-foreground [--muted-foreground:var(--accent-foreground)]';
  const mentionBase = 'flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm';
  const mentionActive =
    'bg-foreground/10 forced-colors:-outline-offset-2 forced-colors:outline-2 forced-colors:outline-[Highlight] dark:bg-foreground/12 forced-colors:outline';

  const handleRowPointerMove = (index: number, selected: boolean, clientX: number, clientY: number) => {
    const prev = lastPointerRef.current;
    if (prev && prev.x === clientX && prev.y === clientY) {
      return;
    }
    lastPointerRef.current = { x: clientX, y: clientY };
    if (!selected) {
      onHover(index);
    }
  };

  const heading = (label: string) => (
    <div
      role="presentation"
      className="text-muted-foreground text-2xs px-2 pt-1.5 pb-1 font-semibold tracking-[0.05em] uppercase"
    >
      {label}
    </div>
  );
  return createPortal(
    <div
      ref={panelRef}
      id={listboxId}
      role="listbox"
      aria-label="输入建议"
      data-focus-behavior="composer-suggestions"
      className="border-border bg-popover text-popover-foreground shadow-floating scrollbar-sleek invisible fixed top-0 left-0 z-50 overflow-y-auto rounded-lg border p-1 data-positioned:visible"
    >
      {items.length === 0 && status === 'ready' ? (
        <div className="text-muted-foreground flex items-center gap-2 px-2 py-1.5 text-xs" role="status">
          {emptyText}
        </div>
      ) : (
        <>
          {items.map((item, index) => {
            const selected = index === activeIndex;
            const prevKind = index > 0 ? items[index - 1]?.kind : null;
            const showGroupHeading = grouped && (item.kind === 'command' || item.kind === 'skill') && item.kind !== prevKind;
            const groupLabel = item.kind === 'skill' ? '技能' : '命令';
            const unavailable = item.kind === 'skill' && !!item.unavailableReason;
            return (
              <div key={item.id}>
                {showGroupHeading ? heading(groupLabel) : null}
                <Button
                  variant="plain"
                  ref={selected ? activeItemRef : null}
                  type="button"
                  role="option"
                  id={`${listboxId}-option-${index}`}
                  aria-selected={selected}
                  aria-disabled={unavailable || undefined}
                  data-selected={selected}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    if (!unavailable && event.button === 0) {
                      onPick(item);
                    }
                  }}
                  tabIndex={-1}
                  onMouseMove={(event) => {
                    if (mode === 'mention' && (event.movementX !== 0 || event.movementY !== 0))
                      handleRowPointerMove(index, selected, event.clientX, event.clientY);
                  }}
                  className={
                    item.kind === 'command' || item.kind === 'skill'
                      ? cn(slashBase, unavailable ? 'cursor-default opacity-50' : slashHover, selected && slashActive)
                      : cn(mentionBase, selected && mentionActive)
                  }
                >
                  {item.kind !== 'file' ? (
                    <>
                      {item.kind === 'skill' ? (
                        <Package className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
                      ) : null}
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            className={cn(
                              'text-chat-code min-w-0 truncate font-medium',
                              !(item.kind === 'skill' && item.displayName) && 'font-mono',
                            )}
                          >
                            {item.kind === 'skill' && item.displayName ? item.displayName : item.token}
                          </span>
                          {item.kind === 'skill' && item.displayName ? (
                            <span className="text-2xs text-muted-foreground min-w-0 truncate font-mono">{item.token}</span>
                          ) : null}
                          {item.argumentHint ? (
                            <span className="text-2xs text-muted-foreground min-w-0 truncate font-mono">{item.argumentHint}</span>
                          ) : null}
                        </span>
                        {item.kind === 'skill' && item.unavailableReason ? (
                          <span className="text-muted-foreground block truncate text-xs">{item.unavailableReason}</span>
                        ) : item.description ? (
                          <span className="text-muted-foreground block truncate text-xs">{item.description}</span>
                        ) : null}
                        {item.annotation ? (
                          <span className="text-muted-foreground block text-xs break-all">{item.annotation}</span>
                        ) : null}
                      </span>
                      {item.kind === 'skill' ? (
                        <span className="text-2xs text-muted-foreground shrink-0 pt-0.5">{scopeLabel(item.scope)}</span>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <FileTypeIcon
                        path={item.path}
                        directory={item.path.endsWith('/')}
                        className="text-muted-foreground size-3.5 shrink-0"
                      />
                      <span className="flex min-w-0 flex-1 items-center gap-1">
                        <FilenameFirstPath path={item.path} />
                      </span>
                    </>
                  )}
                </Button>
              </div>
            );
          })}
          {status !== 'ready' ? (
            <>
              {grouped ? heading('技能') : null}
              <div role="status" className="text-muted-foreground flex items-center gap-2 px-2 py-1.5 text-xs">
                {status === 'loading' ? (
                  <>
                    <LoaderCircle className="size-3.5 animate-spin" />
                    正在加载技能…
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1">无法加载技能</span>
                    <Button
                      variant="plain"
                      type="button"
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={onRetry}
                      className="text-foreground hover:bg-accent hover:text-accent-foreground flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5"
                    >
                      <RotateCcw className="size-3" />
                      重试
                    </Button>
                  </>
                )}
              </div>
            </>
          ) : null}
        </>
      )}
    </div>,
    portalTarget,
  );
}

type RecallPosition = { id: string; recalled: string };

function lastPromptIndex(prompts: readonly { id: string; prompt: string }[], prompt: string): number {
  for (let index = prompts.length - 1; index >= 0; index -= 1) {
    if (prompts[index]?.prompt === prompt) {
      return index;
    }
  }
  return -1;
}

export function Composer({ fileInsertion }: { fileInsertion?: RefObject<((paths: string[]) => void) | null> }) {
  const { state, actions } = useChat();
  const extension = useChatExtension();
  const composerAgent = state.pendingSwitch ?? state.activeAgent;
  const [caret, setCaret] = useState(state.draft.length);
  const [pickerSelection, setPickerSelection] = useState(initialPickerSelection);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [recall, setRecall] = useState<RecallPosition | null>(null);
  const [lastEdit, setLastEdit] = useState({ draft: state.draft, caret, agent: composerAgent, path: state.workspace.path });
  const editorRef = useRef<import('@tiptap/react').Editor | null>(null);
  useImperativeHandle(
    fileInsertion,
    () => (paths) => {
      const editor = editorRef.current;
      if (!editor || editor.isDestroyed || !paths.length) return;
      const insert = () => {
        if (editorRef.current !== editor || editor.isDestroyed) return;
        const { state, view } = editor;
        const before = state.selection.$from.parent.textBetween(0, state.selection.$from.parentOffset, '\n', promptLeafText);
        const text = mentionLead(before, before.length) + paths.map(formatFileReference).join(' ') + ' ';
        view.dispatch(state.tr.insertText(text).scrollIntoView());
        view.focus();
      };
      if (editor.view.composing)
        editor.view.dom.addEventListener('compositionend', () => requestAnimationFrame(insert), { once: true });
      else insert();
    },
    [],
  );
  const dictation = useComposerDictation(editorRef);
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = rootRef.current;
    const pane = field?.closest('[data-native-chat-root]');
    if (!field || !pane) return;
    let height = 0;
    const update = (next: number) => {
      if (!next || next === height) return;
      height = next;
      field.style.setProperty('--chat-pane-height', next + 'px');
    };
    const resize = new ResizeObserver(([entry]) => update(entry?.contentRect.height ?? 0));
    resize.observe(pane);
    return () => resize.disconnect();
  }, []);
  const composerAnchorRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  // Prompt recall derives from the visible transcript, like orca: oldest first, adjacent duplicates collapsed.
  const sentPrompts = useMemo(() => {
    const prompts: { id: string; prompt: string; skills: PickedSkill[] }[] = [];
    for (const message of state.messages) {
      if (message.role !== 'user') {
        continue;
      }
      const prompt = message.markdown.trim();
      if (!prompt) {
        continue;
      }
      if (prompts.at(-1)?.prompt === prompt) {
        prompts.pop();
      }
      prompts.push({ id: message.id, prompt, skills: message.pickedSkills ?? [] });
    }
    return prompts;
  }, [state.messages]);

  const isCaretOnVisualEdge = useCallback(
    (edge: 'start' | 'end'): boolean => {
      const editor = editorRef.current;
      if (!editor || editor.isDestroyed) {
        return edge === 'start' ? caret === 0 : caret === state.draft.length;
      }
      const { selection, doc } = editor.state;
      if (!selection.empty) {
        return false;
      }
      const before = doc.textBetween(0, selection.from, '\n', promptLeafText);
      const after = doc.textBetween(selection.from, doc.content.size, '\n', promptLeafText);
      if (before === '' && after === '') {
        return true;
      }
      const beyond = edge === 'start' ? before : after;
      return !beyond.includes('\n') && editor.view.endOfTextblock(edge === 'start' ? 'up' : 'down');
    },
    [caret, state.draft.length],
  );

  const focusComposer = useCallback(() => {
    editorRef.current?.commands.focus('end');
  }, []);

  // Typing anywhere in the chat pane redirects to the composer, as Orca's root key routing does.
  useEffect(() => {
    const ownsKeys = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest(
        'input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="checkbox"], [role="combobox"], [role="menuitem"], [role="option"], [role="radio"], [role="slider"], [role="switch"], [role="textbox"], [data-native-chat-typing-redirect-ignore="true"]',
      ) !== null;
    const isPressable = (target: EventTarget | null) =>
      target instanceof Element && target.closest('a[href], button, [role="button"]') !== null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || (!IS_MAC && event.altKey)) {
        return;
      }
      const target = event.target;
      const root = rootRef.current?.closest('[data-native-chat-root]');
      const inRoot = target === document.body || (target instanceof Node && root instanceof Node && root.contains(target));
      if (!inRoot || ownsKeys(target)) {
        return;
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (event.shiftKey) {
          return;
        }
        event.preventDefault();
        editorRef.current?.commands.focus('end');
        return;
      }
      if (event.key.length !== 1) {
        return;
      }
      if (event.key === ' ' && isPressable(target)) {
        return;
      }
      const editor = editorRef.current;
      if (!editor) {
        return;
      }
      event.preventDefault();
      editor.chain().focus('end').insertContent(event.key).run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const recalledUnedited = recall !== null && recall.recalled === state.draft;
  const mentionCandidates = useMemo(() => withFolderPaths(state.workspace.files), [state.workspace.files]);
  const before = state.draft.slice(0, caret);
  const trigger = useMemo(() => {
    if (extension || recalledUnedited) return null;
    const match = slashTrigger(before, composerAgent);
    // Moving back over the separator must not reopen the picker for an existing pill.
    return match && !state.pickedSkills.some((skill) => skill.offset === match.start) ? match : null;
  }, [extension, before, composerAgent, recalledUnedited, state.pickedSkills]);
  const { snapshot: plugins } = usePlugins();
  const scan = useSlashCatalog(composerAgent, state.workspace.path, !!trigger && trigger.triggerKey !== dismissedKey);
  const autocomplete = useMemo<Autocomplete>(() => {
    if (extension || recalledUnedited) return { mode: 'none' };
    if (trigger)
      return {
        mode: 'slash',
        ...trigger,
        items: [
          ...slashItems(composerAgent, trigger, scan.catalog, state.runtimeCommands),
          ...pluginSlashRows(composerAgent, state.workspace.path, plugins, trigger, state.runtimeCommands, scan.catalog),
        ],
      };
    return deriveMention(before, mentionCandidates, state.workspace.path, dismissedKey);
  }, [
    extension,
    recalledUnedited,
    trigger,
    composerAgent,
    scan.catalog,
    plugins,
    state.runtimeCommands,
    before,
    mentionCandidates,
    state.workspace.path,
    dismissedKey,
  ]);
  const triggerKey = autocomplete.mode === 'none' ? null : autocomplete.triggerKey;
  const visible = autocomplete.mode !== 'none' && dismissedKey !== autocomplete.triggerKey;
  const items = autocomplete.mode === 'none' ? [] : autocomplete.items;
  const pinned = pickerSelection.id ? items.findIndex((item) => item.id === pickerSelection.id) : -1;
  const safeIndex = pinned >= 0 ? pinned : autocomplete.mode === 'slash' ? preferredIndex(autocomplete.items) : 0;

  const contextChanged = lastEdit.agent !== composerAgent || lastEdit.path !== state.workspace.path;
  if (contextChanged || lastEdit.draft !== state.draft || lastEdit.caret !== caret) {
    setLastEdit({ draft: state.draft, caret, agent: composerAgent, path: state.workspace.path });
    setPickerSelection(initialPickerSelection);
    if (
      dismissedKey &&
      (contextChanged || triggerKey !== dismissedKey || editReplacesTriggerToken(lastEdit.draft, state.draft, dismissedKey))
    )
      setDismissedKey(null);
  }

  const pickItem = (item: PickerItem, via: 'click' | 'tab' | 'enter' = 'click') => {
    if (autocomplete.mode === 'none') return;
    const { start } = autocomplete;
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || editor.view.composing) return;
    const apply = (next: string, nextCaret: number, skill?: PickedSkill) => {
      const end = state.draft.length - (next.length - nextCaret);
      completePrompt(editor, start, end, next.slice(start, nextCaret), skill);
      setCaret(nextCaret);
      setDismissedKey(null);
    };
    if (item.kind === 'file') {
      rememberMentionFile(state.workspace.path, item.path);
      const first = state.draft.slice(0, start) + mentionLead(state.draft, start) + formatFileReference(item.path) + ' ';
      apply(first + state.draft.slice(caret).replace(/^ /, ''), first.length);
      return;
    }
    if (autocomplete.mode !== 'slash' || (item.kind === 'skill' && item.unavailableReason)) return;
    const next = completeSlash(state.draft, caret, autocomplete, item);
    if (item.id === 'builtin:orchestration') {
      if (via === 'enter' && !next.tail.trim() && !state.editingQueueId) {
        actions.setDraft(item.token);
        actions.send();
      } else apply(next.draft, next.caret);
      return;
    }
    const leadingMcp = item.id === 'command:mcp' && !state.draft.slice(0, start).trim();
    if ((autocomplete.dispatchable || leadingMcp) && item.kind === 'command' && !state.editingQueueId) {
      const mode = item.name === 'plan' || item.name === 'default';
      const panel = (item.id.startsWith('plugin:') || ['mcp', 'fork', 'resume'].includes(item.name)) && via !== 'tab';
      const rest = next.tail.trim();
      const preserve = item.name === 'resume' && !!rest && !/^\/resume(?:\s|$)/i.test(state.draft);
      if (item.host && !preserve && (mode || panel || (via === 'enter' && !rest))) {
        if (actions.runSlashCommand(item.name, next.tail)) {
          setDismissedKey(null);
          setPickerSelection(initialPickerSelection);
          return;
        }
      }
      if (!item.host && via === 'enter' && !rest) {
        actions.setDraft(item.token);
        actions.send();
        return;
      }
    }
    apply(
      next.draft,
      next.caret,
      item.kind === 'skill' ? { agent: composerAgent, token: item.token, name: item.name, path: item.path } : undefined,
    );
  };

  const headQueued = state.queue[0];
  const headSendable = headQueued && !headQueued.failure && headQueued.targetAgent === state.activeAgent;
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && event.defaultPrevented && !visible) {
      return;
    }
    if (visible) {
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setPickerSelection({ id: items[(safeIndex + step + items.length) % items.length]?.id, source: 'keyboard' });
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && items.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        const item = items[safeIndex];
        if (item) {
          pickItem(item, event.key === 'Enter' ? 'enter' : 'tab');
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDismissedKey(autocomplete.triggerKey);
        return;
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (state.mcpTrayOpen) {
        actions.closeMcpTray();
      } else if (state.replyTarget) {
        actions.setReplyTarget(null);
      } else if (state.isWorking && !state.isStopping && (!extension || extension.stop)) {
        actions.stop();
      }
      return;
    }
    const activeRecall = recall && recall.recalled === state.draft ? recall : null;
    const recallingDown = event.key === 'ArrowDown' && activeRecall !== null;
    const markdownKey = event.key === 'Enter' || event.key === 'Tab' || event.key === 'ArrowDown' || event.key === 'ArrowRight';
    if (
      autocomplete.mode === 'none' &&
      !recallingDown &&
      markdownKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      editorRef.current &&
      applyMarkdownKeyEdit(editorRef.current, event.key as MarkdownKey, event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    const plainArrow = arrow && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if (plainArrow && state.attachments.length === 0 && autocomplete.mode === 'none') {
      const recalling = activeRecall !== null;
      if (recalling || (event.key === 'ArrowUp' && state.draft === '')) {
        const edge = event.key === 'ArrowUp' ? 'start' : 'end';
        if (isCaretOnVisualEdge(edge)) {
          let activeIndexInHistory = -1;
          if (activeRecall) {
            activeIndexInHistory = sentPrompts.findIndex((item) => item.id === activeRecall.id);
            if (activeIndexInHistory < 0) {
              activeIndexInHistory = lastPromptIndex(sentPrompts, activeRecall.recalled);
            }
          }
          const next =
            event.key === 'ArrowDown'
              ? sentPrompts[activeIndexInHistory + 1]
              : sentPrompts[activeIndexInHistory < 0 ? sentPrompts.length - 1 : activeIndexInHistory - 1];
          if (next) {
            event.preventDefault();
            event.stopPropagation();
            setRecall({ id: next.id, recalled: next.prompt });
            actions.setDraft(next.prompt, next.skills);
            setCaret(next.prompt.length);
            return;
          }
          if (event.key === 'ArrowDown' && activeRecall) {
            event.preventDefault();
            event.stopPropagation();
            setRecall(null);
            actions.setDraft('');
            setCaret(0);
            return;
          }
        }
      }
    }
    const modified = event.key === 'Enter' && (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
    if (modified && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && headSendable) actions.sendQueuedNow(headQueued.id);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (dictation.view) {
        if (!event.repeat) dictation.send(modified && state.isWorking && !state.pendingSwitch ? 'steer' : 'send');
      } else if (!modified) {
        actions.send();
      } else if (state.draft.trim() !== '' || state.attachments.length > 0) {
        if (state.isWorking && !state.pendingSwitch) {
          actions.steer();
        } else {
          actions.send();
        }
      } else if (!event.repeat && headSendable && (!state.isWorking || !state.pendingSwitch)) {
        actions.sendQueuedNow(headQueued.id);
      }
      return;
    }
  };

  const hasDraft = !!dictation.view || state.draft.trim() !== '' || state.attachments.length > 0;
  const switchingAgent = state.pendingSwitch !== null;
  const steerChord = useSteerChordPreview(
    rootRef,
    {
      alternateSend: state.isWorking && !switchingAgent ? 'steer' : undefined,
      hasDraft,
      chordSteersHead: !state.isWorking || !switchingAgent,
    },
    headSendable && headQueued
      ? () => {
          actions.sendQueuedNow(headQueued.id);
          return true;
        }
      : undefined,
    () => {
      dictation.send(state.isWorking && !switchingAgent ? 'steer' : 'send');
    },
    visible,
    IS_MAC ? 'Meta' : 'Control',
  );
  const placeholder =
    extension?.placeholder ??
    (state.planning
      ? state.planning.ready
        ? '告诉我如何调整计划，或回复“确认执行”'
        : '补充任务目标、分工或约束…'
      : state.coordinatorTarget
        ? '给协调者追加要求，例如“让 Claude 暂停，先请 Codex 检查”'
        : state.isStopping
          ? '将消息加入队列，在停止后运行'
          : '有问题尽管问，@ 或 /');

  return (
    <div
      ref={rootRef}
      data-native-chat-composer-scope={`${state.groupId}:${state.tabId}`}
      data-composer-field=""
      className="bg-chat-pane @container/composer-field shrink-0"
    >
      {state.resumeQuery !== null ? (
        <SessionHistoryDialog
          key={state.tabId}
          query={state.resumeQuery}
          agent={composerAgent}
          onClose={actions.closeResume}
          onLoadErrorClose={actions.closeResume}
          onSelect={actions.resumeHere}
          busy={state.isWorking || state.isStopping}
        />
      ) : null}
      <div className="native-chat-composer-gutter pt-2 pb-4">
        <div ref={composerAnchorRef} className="relative mx-auto w-full max-w-(--chat-content-max-width)">
          {dictation.view && <DictationIndicator dictation={dictation} />}
          <ComposerNotices className="mb-1.5" />
          {state.mcpTrayOpen && <NativeChatMcpTray onClose={actions.closeMcpTray} onLoadErrorClose={actions.closeMcpTray} />}
          {state.queue.length > 0 && <ComposerQueue />}
          {state.approval && <TurnApprovalCard key={state.approval.id} approval={state.approval} />}
          <div data-native-chat-dock-pinned="" className="group/composer native-chat-input relative p-0!">
            {!extension &&
              !isRemote &&
              !!state.workspace.path &&
              (state.changeTurn > 0 || state.messages.some((message) => message.role === 'user')) && (
                <ChatChangeBar
                  path={state.workspace.path}
                  conversationId={state.changeId}
                  groupId={state.groupId}
                  tabId={state.tabId}
                />
              )}
            <div className="native-chat-composer-card py-2">
              <ReplyStrip onDone={focusComposer} />
              {state.attachments.length > 0 && <ComposerAttachments />}
              <PromptEditor
                agent={composerAgent}
                value={state.draft}
                pickedSkills={state.pickedSkills}
                onChange={actions.setDraft}
                onCaretChange={(_text, nextCaret) => setCaret(nextCaret)}
                onFiles={(files) => void actions.addFiles(files)}
                onKeyDown={handleKeyDown}
                placeholder={placeholder}
                editorRef={editorRef}
                ariaExpanded={visible}
                ariaControls={visible ? listboxId : undefined}
                ariaActiveDescendant={visible && items.length > 0 ? `${listboxId}-option-${safeIndex}` : undefined}
                className={cn(
                  'native-chat-editor-height min-h-12 pointer-coarse:min-h-14',
                  state.attachments.length > 0 && 'native-chat-editor-with-attachments',
                )}
              >
                {visible ? (
                  <AutocompletePanel
                    anchorRef={composerAnchorRef}
                    mode={autocomplete.mode}
                    grouped={autocomplete.mode === 'slash' && autocomplete.trigger === '/'}
                    status={scan.status}
                    onRetry={scan.retry}
                    items={items}
                    activeIndex={safeIndex}
                    selectionSource={pickerSelection.source}
                    listboxId={listboxId}
                    emptyText={
                      autocomplete.mode === 'slash'
                        ? autocomplete.trigger === '$'
                          ? '没有匹配的技能'
                          : '没有匹配的命令或技能'
                        : '没有匹配的文件'
                    }
                    onPick={pickItem}
                    onHover={(index) => setPickerSelection({ id: items[index]?.id, source: 'pointer' })}
                  />
                ) : null}
              </PromptEditor>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <ComposerActions
                  dictation={dictation}
                  focusComposer={focusComposer}
                  steerPreview={steerChord.preview}
                  onSteerPreview={steerChord.runPreview}
                />
              </div>
            </div>
          </div>
          {!extension && <WorkspaceBar />}
        </div>
      </div>
    </div>
  );
}
