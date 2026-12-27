import { Input } from '@/chat/ui/input';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileTypeIcon } from './file-type-icon';
import { SquareTerminal } from 'lucide-react';
import { AgentIcon } from '@/chat/components/AgentIcon';
import { agentLabel } from '@/chat/components/option-copy';
import { focusPaneComposer } from '@/chat/lib/focus-pane-composer';
import { Button } from '@/chat/ui/button';
import { tabTitle, useShell, type WorkbenchGroup, type WorkbenchNode } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { mentionHistoryFor, rankMentionFiles, rememberMentionFile } from '@/chat/lib/mention-files';
import { cn } from '@/lib/class-names';

const CREATE_ENTRY_LISTBOX_ID = 'tab-create-entry-results';

type NewTabEntryResult = {
  id: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  run: () => void;
};

function collectGroups(node: WorkbenchNode, groups: WorkbenchGroup[] = []): WorkbenchGroup[] {
  if (node.kind === 'group') {
    groups.push(node.group);
  } else {
    collectGroups(node.first, groups);
    collectGroups(node.second, groups);
  }
  return groups;
}

export default function NewTabMenu({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const { shell, actions } = useShell();
  const [query, setQuery] = useState('');
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const normalized = query.trim().toLowerCase();
  const tokens = useMemo(() => normalized.split(/\s+/).filter(Boolean), [normalized]);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const launchChat = useCallback(
    (agent?: AgentId) => {
      onClose();
      actions.createTab(groupId, agent);
      focusPaneComposer(groupId);
    },
    [actions, groupId, onClose],
  );

  const matchesTokens = useCallback(
    (values: readonly string[]) => {
      if (tokens.length === 0) return false;
      const haystack = values.join(' ').toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    },
    [tokens],
  );

  const defaultAgent: AgentId = shell.launchAgents.includes(shell.defaultAgent)
    ? shell.defaultAgent
    : (shell.launchAgents[0] ?? shell.defaultAgent);

  const createOptions = useMemo(
    () => [
      {
        id: 'new-chat',
        label: `新建 ${agentLabel(defaultAgent)} 智能体`,
        icon: <AgentIcon agent={defaultAgent} size={15} />,
        keywords: ['新对话', 'new chat', 'chat', 'new', '对话', '新聊天', 'chat tab', defaultAgent, agentLabel(defaultAgent)],
        run: () => launchChat(defaultAgent),
      },
      {
        id: 'new-terminal',
        label: '新建终端',
        icon: <SquareTerminal className="size-3.5" />,
        keywords: ['终端', 'terminal', 'shell', 'pty', 'zsh', 'bash', 'cli'],
        run: () => {
          onClose();
          actions.openTerminalTab({ groupId });
        },
      },
    ],
    [actions, defaultAgent, groupId, launchChat, onClose],
  );

  const agentOptions = useMemo(
    () =>
      shell.launchAgents.map((agent) => ({
        id: `agent:${agent}`,
        label: agentLabel(agent),
        keywords: [agent, agentLabel(agent)],
      })),
    [shell.launchAgents],
  );

  const results = useMemo<NewTabEntryResult[]>(() => {
    if (tokens.length === 0) return [];
    const rows: NewTabEntryResult[] = [];
    for (const group of collectGroups(shell.root)) {
      for (const tab of group.tabs) {
        if (group.id === shell.activeGroupId && tab.id === group.activeTabId) continue;
        const title = tabTitle(tab);
        const path = tab.kind === 'file' ? tab.path : '';
        if (!matchesTokens([title, path])) continue;
        rows.push({
          id: `tab:${tab.id}`,
          label: '切换标签页',
          detail: title,
          icon:
            tab.kind === 'chat' ? (
              <AgentIcon agent={tab.session.pendingSwitch ?? tab.session.activeAgent} size={14} />
            ) : tab.kind === 'terminal' ? (
              tab.agent ? (
                <AgentIcon agent={tab.agent} size={14} />
              ) : (
                <SquareTerminal className="size-3.5 shrink-0" />
              )
            ) : (
              <FileTypeIcon path={path} className="size-3.5 shrink-0" />
            ),
          run: () => {
            onClose();
            actions.setActiveGroup(group.id);
            actions.activateTab(group.id, tab.id);
          },
        });
      }
    }
    for (const option of createOptions) {
      if (!matchesTokens([option.label, ...option.keywords])) continue;
      rows.push({
        id: `menu:${option.id}`,
        label: option.label,
        icon: <span className="text-muted-foreground flex shrink-0 items-center justify-center">{option.icon}</span>,
        run: option.run,
      });
    }
    for (const option of agentOptions) {
      if (!matchesTokens([option.label, ...option.keywords])) continue;
      const agent = option.id.slice('agent:'.length) as AgentId;
      rows.push({
        id: `menu:${option.id}`,
        label: option.label,
        icon: <AgentIcon agent={agent} size={14} />,
        run: () => launchChat(agent),
      });
    }
    const files = shell.workspace.path
      ? rankMentionFiles(normalized, shell.workspace.files, mentionHistoryFor(shell.workspace.path))
      : [];
    for (const path of files) {
      if (!matchesTokens([path])) continue;
      rows.push({
        id: `file:${path}`,
        label: '打开文件',
        detail: path,
        icon: <FileTypeIcon path={path} className="size-3.5 shrink-0" />,
        run: () => {
          onClose();
          if (shell.workspace.path) rememberMentionFile(shell.workspace.path, path);
          actions.openFile(path, groupId);
        },
      });
    }
    return rows;
  }, [
    actions,
    agentOptions,
    createOptions,
    groupId,
    launchChat,
    matchesTokens,
    normalized,
    onClose,
    shell.root,
    shell.activeGroupId,
    shell.workspace.files,
    shell.workspace.path,
    tokens.length,
  ]);

  const hasQuery = tokens.length > 0;
  const activeIndex =
    results.length === 0 ? -1 : Math.max(0, pinnedId === null ? 0 : results.findIndex((row) => row.id === pinnedId));
  const selected = activeIndex >= 0 ? results[activeIndex] : undefined;
  const statusMessage = '没有匹配的标签页、文件或智能体';

  const submitResult = (result: NewTabEntryResult | undefined) => {
    if (!result) {
      if (!hasQuery) launchChat();
      return;
    }
    result.run();
  };

  const focusStaticEdge = (edge: 'first' | 'last') => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[data-new-tab-static-item]'));
    if (items.length === 0) return;
    (edge === 'first' ? items[0] : items[items.length - 1])?.focus();
  };

  return (
    <div
      ref={menuRef}
      className="new-tab-menu flex w-72 max-w-[calc(100vw-1rem)] flex-col"
      role="dialog"
      aria-label="新建标签页"
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') return;
      }}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (target === inputRef.current) return;
        if (event.key === 'Escape') return;
        if (target.hasAttribute('data-create-row-item')) {
          const row = target.closest('[data-create-row]');
          const buttons = row ? Array.from(row.querySelectorAll<HTMLButtonElement>('[data-create-row-item]')) : [];
          const index = buttons.indexOf(target as HTMLButtonElement);
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            const delta = event.key === 'ArrowRight' ? 1 : -1;
            buttons[(index + delta + buttons.length) % buttons.length]?.focus();
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            findStaticItems(menuRef.current)[0]?.focus();
          }
          return;
        }
        if (target.hasAttribute('data-new-tab-static-item')) {
          const items = findStaticItems(menuRef.current);
          const index = items.indexOf(target as HTMLButtonElement);
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (event.key === 'ArrowUp' && index === 0) inputRef.current?.focus();
            else items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
          }
        }
      }}
    >
      <form
        className={hasQuery ? 'pb-1' : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          submitResult(selected);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            submitResult(selected);
            return;
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (results.length > 0) {
              event.preventDefault();
              event.stopPropagation();
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              const nextIndex =
                activeIndex < 0
                  ? event.key === 'ArrowDown'
                    ? 0
                    : results.length - 1
                  : (activeIndex + delta + results.length) % results.length;
              setPinnedId(results[nextIndex]?.id ?? null);
              return;
            }
            if (!hasQuery) {
              event.preventDefault();
              event.stopPropagation();
              focusStaticEdge(event.key === 'ArrowDown' ? 'first' : 'last');
              return;
            }
          }
          if (event.key !== 'Escape') event.stopPropagation();
        }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="tab-entry-omnibox text-foreground relative -mx-1 -mt-1 flex items-center px-3 text-xs">
          <Input
            surface="plain"
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPinnedId(null);
            }}
            role="combobox"
            aria-expanded={hasQuery && results.length > 0}
            aria-controls={hasQuery && results.length > 0 ? CREATE_ENTRY_LISTBOX_ID : undefined}
            aria-autocomplete="list"
            aria-activedescendant={selected ? `tab-create-entry-result-${activeIndex}` : undefined}
            aria-label="搜索打开的标签页、历史记录、文件、URL 和智能体…"
            placeholder="搜索打开的标签页、历史记录、文件、URL 和智能体…"
            spellCheck={false}
            autoComplete="off"
            className="text-foreground placeholder:text-muted-foreground h-9 w-full min-w-0 rounded-none border-0 bg-transparent px-0 text-xs font-normal shadow-none outline-none placeholder:font-normal focus-visible:border-0 focus-visible:ring-0 aria-invalid:border-0 aria-invalid:ring-0"
          />
        </div>
        {hasQuery && results.length === 0 ? (
          <div role="status" className="space-y-1 px-1">
            <div className="text-muted-foreground flex min-h-6 items-center gap-1.5 rounded-[7px] px-1 text-[11px] leading-5">
              <span className="truncate">{statusMessage}</span>
            </div>
          </div>
        ) : null}
        {hasQuery ? (
          <div className="space-y-0.5 px-1" id={CREATE_ENTRY_LISTBOX_ID} role={results.length > 0 ? 'listbox' : undefined}>
            {results.map((result, index) => (
              <Button
                variant="plain"
                key={result.id}
                type="button"
                id={`tab-create-entry-result-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                onPointerMove={() => {
                  if (index !== activeIndex) setPinnedId(result.id);
                }}
                onClick={() => submitResult(result)}
                className={cn(
                  'flex h-6 w-full min-w-0 items-center gap-1.5 rounded-[7px] px-1 text-left text-[11px] leading-5 font-normal outline-none',
                  index === activeIndex
                    ? 'text-accent-foreground bg-black/8 dark:bg-white/14'
                    : 'text-muted-foreground hover:text-accent-foreground hover:bg-black/8 dark:hover:bg-white/14',
                )}
              >
                <span className="flex shrink-0 items-center justify-center [&_svg]:shrink-0">{result.icon}</span>
                <span className="min-w-0 shrink-0 truncate font-medium">{result.label}</span>
                {result.detail ? (
                  <>
                    <span className="text-muted-foreground/70 shrink-0" aria-hidden="true">
                      ·
                    </span>
                    <span className="min-w-0 flex-1 truncate">{result.detail}</span>
                  </>
                ) : null}
              </Button>
            ))}
          </div>
        ) : (
          <>
            <div className="new-tab-menu-separator -mx-[6px] my-0 mb-1.5 h-px" role="separator" />
            <div className="flex min-w-0 items-center gap-0.5" data-create-row="">
              {createOptions.map((option) => (
                <Button
                  variant="plain"
                  key={option.id}
                  type="button"
                  tabIndex={-1}
                  aria-label={option.label}
                  shortcut={option.id === 'new-chat' ? 'new-agent' : 'new-tab'}
                  tooltipSide="bottom"
                  data-create-row-item={option.id}
                  onClick={() => {
                    onClose();
                    option.run();
                  }}
                  className="text-muted-foreground hover:text-foreground flex h-7 w-9 shrink-0 items-center justify-center rounded-[7px] outline-hidden hover:bg-black/8 dark:hover:bg-white/14"
                >
                  {option.icon}
                </Button>
              ))}
            </div>
            <div className="new-tab-menu-separator -mx-[6px] my-[6px] h-px" role="separator" />
            <div className="flex flex-col gap-0">
              {agentOptions.map((option) => {
                const agent = option.id.slice('agent:'.length) as AgentId;
                return (
                  <Button
                    variant="plain"
                    key={option.id}
                    type="button"
                    role="menuitem"
                    data-new-tab-static-item=""
                    data-agent-launch-row=""
                    onClick={() => launchChat(agent)}
                    className="text-foreground flex min-h-9 w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-[13px] leading-4 font-medium outline-hidden hover:bg-black/8 focus-visible:bg-black/8 dark:hover:bg-white/14 dark:focus-visible:bg-white/14"
                  >
                    <AgentIcon agent={agent} size={14} />
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  </Button>
                );
              })}
            </div>
          </>
        )}
      </form>
    </div>
  );
}

function findStaticItems(root: HTMLElement | null): HTMLButtonElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[data-new-tab-static-item]'));
}
