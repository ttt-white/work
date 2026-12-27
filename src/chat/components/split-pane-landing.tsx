import { Button } from '@/chat/ui/button';
import { useId, useMemo, useRef, useState } from 'react';
import { FileTypeIcon } from './file-type-icon';
import { ChevronDown, FilePlus, SquareTerminal, X } from 'lucide-react';

import { AgentIcon } from '@/chat/components/AgentIcon';
import { requestMarkdown } from './markdown-commands';
import { agentLabel } from '@/chat/components/option-copy';
import { mentionHistoryFor, rankMentionFiles, rememberMentionFile } from '@/chat/lib/mention-files';
import { useShell } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';

import { focusPaneComposer } from '@/chat/lib/focus-pane-composer';

type QuickActionItem = {
  id: string;
  label: string;
  keywords: string;
  icon: 'terminal' | 'markdown';
  run: () => void;
};

export function SplitPaneLanding({ groupId, autoFocus }: { groupId: string; autoFocus: boolean }) {
  const { shell, actions } = useShell();
  const inputRef = useRef<HTMLInputElement>(null);
  const emptyId = useId();
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const agents = useMemo<AgentId[]>(() => {
    const base: AgentId[] = shell.launchAgents.length > 0 ? [...shell.launchAgents] : [shell.defaultAgent];
    return base.sort((a, b) => Number(b === shell.defaultAgent) - Number(a === shell.defaultAgent));
  }, [shell.launchAgents, shell.defaultAgent]);
  const defaultAgent: AgentId = agents[0] ?? 'pi';

  const quickActions = useMemo<QuickActionItem[]>(
    () => [
      {
        id: 'action:terminal',
        label: '终端',
        keywords: 'terminal shell pty zsh bash cli 终端 命令行',
        icon: 'terminal',
        run: () => {
          actions.openTerminalTab({ groupId });
        },
      },
      {
        id: 'action:markdown',
        label: 'Markdown',
        keywords: 'markdown md',
        icon: 'markdown',
        run: () => requestMarkdown('new', groupId),
      },
    ],
    [actions, groupId],
  );

  const text = query.trim();
  const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = text
    ? agents.filter((agent) => tokens.every((token) => `${agent} ${agentLabel(agent)} 新建 智能体`.toLowerCase().includes(token)))
    : [];
  const actionMatches = text
    ? quickActions.filter((action) => tokens.every((token) => `${action.label} ${action.keywords}`.toLowerCase().includes(token)))
    : quickActions;
  const { path, files } = shell.workspace;
  const fileMatches = text && path ? rankMentionFiles(text, files, mentionHistoryFor(path)).slice(0, 8) : [];

  const ids = text
    ? [
        ...matches.map((agent) => `agent:${agent}`),
        ...actionMatches.map((a) => a.id),
        ...fileMatches.map((file) => `file:${file}`),
      ]
    : ['default-agent', ...quickActions.map((a) => a.id)];
  const selected = choice && ids.includes(choice) ? choice : (ids[0] ?? '');

  const launch = (agent: AgentId = defaultAgent) => {
    actions.createTab(groupId, agent);
    focusPaneComposer(groupId);
  };
  const changeQuery = (value: string) => {
    setChoice(null);
    setQuery(value);
  };

  return (
    <div data-split-pane-landing="" className="bg-background absolute inset-0 flex min-h-0 flex-col overflow-hidden">
      <div className="flex h-7 shrink-0 items-center justify-end pr-1">
        <Button variant="plain"
          type="button"
          className="workbench-strip-btn"
          tooltip
          aria-label="关闭窗格"
          data-keep-pane-focus=""
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => actions.closePane(groupId)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
        <div className="flex min-h-full w-full flex-col items-center justify-center px-4 pt-4 pb-10">
          <div className="split-pane-landing w-full max-w-[380px]">
            <Command
              density="card"
              className="h-auto"
              label="搜索智能体和文件"
              shouldFilter={false}
              loop
              value={selected}
              onValueChange={(value) => {
                if (ids.includes(value)) setChoice(value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'ArrowRight' && !text && selected === 'default-agent' && agents.length > 0) {
                  event.preventDefault();
                  setPickerOpen(true);
                } else if (event.key === 'Escape' && text) {
                  event.preventDefault();
                  changeQuery('');
                }
              }}
            >
              <CommandInput
                ref={inputRef}
                autoFocus={autoFocus}
                value={query}
                onValueChange={changeQuery}
                placeholder="搜索智能体和文件"
                aria-describedby={ids.length ? undefined : emptyId}
              />
              <CommandList>
                {!text ? (
                  <CommandGroup>
                    <CommandItem value="default-agent" selection="palette" onSelect={() => launch(defaultAgent)}>
                      <AgentIcon agent={defaultAgent} size={16} />
                      <span className="min-w-0 flex-1 truncate">{`新建 ${agentLabel(defaultAgent)} 智能体`}</span>
                      <DropdownMenu open={pickerOpen} onOpenChange={setPickerOpen}>
                        <DropdownMenuTrigger asChild>
                          <Button variant="plain"
                            type="button"
                            tooltip
                            aria-label="选择智能体"
                            className="text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded focus-visible:ring-2"
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                            }}
                          >
                            <ChevronDown className="size-3.5" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          sideOffset={6}
                          className="w-64"
                          onClick={(event) => event.stopPropagation()}
                          onCloseAutoFocus={(event) => {
                            event.preventDefault();
                            inputRef.current?.focus({ preventScroll: true });
                          }}
                        >
                          {agents.map((agent) => (
                            <DropdownMenuItem key={agent} onSelect={() => launch(agent)}>
                              <AgentIcon agent={agent} size={16} />
                              <span className="min-w-0 flex-1 truncate">{`新建 ${agentLabel(agent)} 智能体`}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </CommandItem>
                    {actionMatches.map((action) => (
                      <CommandItem key={action.id} value={action.id} selection="palette" onSelect={action.run}>
                        {action.icon === 'terminal' ? (
                          <SquareTerminal className="text-muted-foreground size-4" />
                        ) : (
                          <FilePlus className="text-muted-foreground size-4" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{action.label}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}
                {text && matches.length ? (
                  <CommandGroup heading="智能体">
                    {matches.map((agent) => (
                      <CommandItem key={agent} value={`agent:${agent}`} selection="palette" onSelect={() => launch(agent)}>
                        <AgentIcon agent={agent} size={16} />
                        <span className="min-w-0 flex-1 truncate">{`新建 ${agentLabel(agent)} 智能体`}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}
                {text && actionMatches.length ? (
                  <CommandGroup heading="新建">
                    {actionMatches.map((action) => (
                      <CommandItem key={action.id} value={action.id} selection="palette" onSelect={action.run}>
                        {action.icon === 'terminal' ? (
                          <SquareTerminal className="text-muted-foreground size-4" />
                        ) : (
                          <FilePlus className="text-muted-foreground size-4" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{action.label}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null}
                {fileMatches.length ? (
                  <CommandGroup heading="文件">
                    {fileMatches.map((file) => {
                      const slash = file.lastIndexOf('/');
                      return (
                        <CommandItem
                          key={file}
                          value={`file:${file}`}
                          selection="palette"
                          onSelect={() => {
                            rememberMentionFile(path, file);
                            actions.openFile(file, groupId);
                          }}
                        >
                          <FileTypeIcon path={file} className="text-muted-foreground size-4" />
                          <span className="max-w-full min-w-0 shrink-0 truncate">{file.slice(slash + 1)}</span>
                          {slash >= 0 ? (
                            <span className="text-muted-foreground ml-auto min-w-0 truncate text-xs">{file.slice(0, slash)}</span>
                          ) : null}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ) : null}
                {!ids.length ? (
                  <div id={emptyId} className="text-muted-foreground py-6 text-center text-sm">
                    没有匹配项
                  </div>
                ) : null}
              </CommandList>
            </Command>
          </div>
        </div>
      </div>
    </div>
  );
}
