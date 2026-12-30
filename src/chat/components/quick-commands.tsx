import { retryableDialog } from './retryable-lazy';
import type { QuickCommandEdit as Editor, EditorProps } from './quick-command-dialog';
import { Input } from '@/chat/ui/input';
import { shortcutAction } from '@/chat/lib/keyboard-bindings';
import {
  listenForWorkbenchKeys,
  shortcutCovered,
  terminalOwnsShortcut,
  workbenchShortcutTargetAllows,
} from '@/chat/lib/workbench-shortcuts';
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Copy, Pencil, Plus, Search, SquareTerminal, Trash2 } from 'lucide-react';
import { cn } from '@/lib/class-names';
import { AGENT_NAMES } from '@/chat/data';
import { useShell, type WorkbenchGroup } from '@/chat/store';
import { quickCommandMatches, searchQuickCommands } from '@/chat/lib/quick-commands';
import { WorktreeCatalogContext, type WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import type { QuickCommand } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverAnchor } from '@/chat/ui/popover';
import { AgentIcon } from './AgentIcon';
import { copyTextToClipboard } from './context-menu';
import { SettingsRow } from './settings-layout';

export function useProjectQuickCommands() {
  const { shell, actions } = useShell();
  const catalog = useContext(WorktreeCatalogContext);
  const workspace = shell.workspace.path;
  const project = catalog?.byPath.get(workspace)?.repository.path ?? workspace;
  const commands = useMemo(() => {
    const visible = shell.quickCommands.filter((row) => quickCommandMatches(row, workspace, project));
    return [...visible.filter((row) => row.scope === 'workspace'), ...visible.filter((row) => row.scope === 'global')];
  }, [shell.quickCommands, workspace, project]);
  return {
    project,
    commands,
    run: (command: QuickCommand, groupId: string) => actions.runQuickCommand(command.id, groupId, workspace, project),
  };
}

const CommandEditor = retryableDialog(
  '快捷命令',
  () => import('./quick-command-dialog'),
  ({ close }) => close(),
);

export function QuickCommandDialog(props: EditorProps) {
  return <CommandEditor {...props} />;
}

function RowActions({ item, edit }: { item: QuickCommand; edit: (state: Editor) => void }) {
  return (
    <div
      role="group"
      aria-label="快捷命令操作"
      className="flex shrink-0 items-center gap-0.5"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={'复制 ' + item.title}
        onClick={() => copyTextToClipboard(item.command)}
      >
        <Copy className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={'编辑 ' + item.title}
        onClick={() => edit({ action: 'edit', item })}
      >
        <Pencil className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={'删除 ' + item.title}
        onClick={() => edit({ action: 'delete', item })}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}

export function QuickCommandSettings({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell } = useShell();
  const [editor, edit] = useState<Editor>();
  const project = catalog.byPath.get(shell.workspace.path)?.repository.path ?? shell.workspace.path;
  return (
    <>
      {!shell.quickCommands.length && (
        <p className="text-muted-foreground px-5 py-4 text-xs">还没有快捷命令。添加后可从窗格菜单运行。</p>
      )}
      {shell.quickCommands.map((item) => (
        <SettingsRow
          key={item.id}
          title={item.title}
          description={[
            item.scope === 'global' ? '全局' : item.workspacePath,
            item.action === 'agent-prompt'
              ? AGENT_NAMES[item.agent]
              : item.action === 'draft'
                ? '聊天草稿'
                : item.appendEnter
                  ? '运行'
                  : '插入',
            item.command.slice(0, 180),
          ]
            .filter(Boolean)
            .join(' · ')}
          control={<RowActions item={item} edit={edit} />}
        />
      ))}
      <div className="px-5 py-3">
        <Button id="add-quick-command" variant="outline" size="sm" onClick={() => edit({ action: 'add' })}>
          <Plus />
          添加快捷命令
        </Button>
      </div>
      {editor && <QuickCommandDialog current={editor} project={project} catalog={catalog} close={() => edit(undefined)} />}
    </>
  );
}

function QuickCommandList({
  commands,
  recent,
  run,
  edit,
}: {
  commands: QuickCommand[];
  recent: QuickCommand;
  run: (item: QuickCommand) => void;
  edit: (state: Editor) => void;
}) {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [selected, select] = useState<string>();
  const rows = useMemo(
    () => [
      ...searchQuickCommands(
        commands.filter((c) => c.scope === 'workspace'),
        query,
      ),
      ...searchQuickCommands(
        commands.filter((c) => c.scope === 'global'),
        query,
      ),
    ],
    [commands, query],
  );
  const active = rows.find((c) => c.id === selected) ?? (!query.trim() && rows.includes(recent) ? recent : rows[0]);
  const attr = active ? listId + '-' + active.id : undefined;
  const search = commands.length > 1;
  return (
    <div
      onKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          event.defaultPrevented ||
          !active ||
          (event.target as Element).closest('button')
        )
          return;
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) run(active);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          event.stopPropagation();
          const index = (rows.indexOf(active) + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
          select(rows[index]!.id);
          list.current?.querySelectorAll('[role=option]')[index]?.scrollIntoView({ block: 'nearest' });
        }
      }}
    >
      {search && (
        <label className="flex items-center gap-2 border-b px-2">
          <Search className="text-muted-foreground size-3.5" />
          <Input
            surface="plain"
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={attr}
            className="h-8 min-w-0 flex-1 bg-transparent py-0 text-xs outline-none"
            placeholder="搜索快捷命令..."
            aria-label="搜索快捷命令"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              select(undefined);
              if (list.current) list.current.scrollTop = 0;
            }}
          />
        </label>
      )}
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label="快捷命令"
        aria-activedescendant={attr}
        tabIndex={search ? -1 : 0}
        className="scrollbar-sleek max-h-[min(50dvh,380px)] overflow-y-auto py-1 outline-none"
      >
        {!rows.length && <p className="text-muted-foreground p-4 text-center text-xs">未找到匹配的快捷命令</p>}
        {rows.map((item, i) => (
          <div key={item.id}>
            {rows[i - 1]?.scope !== item.scope && (
              <div className="text-muted-foreground px-2 py-1 text-[11px] font-medium">
                {item.scope === 'global' ? '全局' : '项目'}
              </div>
            )}
            <div
              role="option"
              id={listId + '-' + item.id}
              aria-selected={item === active}
              aria-label={item.title}
              onPointerMove={() => select(item.id)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(item)}
              className={cn(
                'group/quick flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-xs',
                item === active && 'bg-accent text-accent-foreground',
              )}
            >
              {item.action === 'agent-prompt' ? (
                <AgentIcon agent={item.agent} size={14} />
              ) : (
                <SquareTerminal className="text-muted-foreground size-3.5 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{item.title}</div>
                <div className="text-muted-foreground truncate text-[11px]">
                  {item.action === 'agent-prompt'
                    ? AGENT_NAMES[item.agent] + ' · '
                    : item.action === 'draft'
                      ? '聊天草稿 · '
                      : ''}
                  {item.command}
                </div>
              </div>
              <div className="can-hover:opacity-0 group-hover/quick:opacity-100 focus-within:opacity-100">
                <RowActions item={item} edit={edit} />
              </div>
            </div>
          </div>
        ))}
      </div>
      <Button className="w-full justify-start" variant="ghost" size="sm" onClick={() => edit({ action: 'add' })}>
        <Plus />
        添加快捷命令…
      </Button>
    </div>
  );
}

export function QuickCommandPopover({
  group,
  focused,
  open,
  setOpen,
}: {
  group: WorkbenchGroup;
  focused: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { shell } = useShell();
  const { commands, run, project } = useProjectQuickCommands();
  const [editor, setEditor] = useState<Editor>();
  const recent = commands.find((c) => c.id === group.recentQuickCommandId) ?? commands[0];
  const available = focused && !!project && !!recent && !shell.settingsOpen && shell.workspaceView === 'workspace';
  useEffect(() => {
    if (!available) return;
    return listenForWorkbenchKeys((event) => {
      if (shortcutAction(event) !== 'quick-commands' || terminalOwnsShortcut(event, 'quick-commands')) return;
      if (
        !open &&
        (shortcutCovered() ||
          (!workbenchShortcutTargetAllows(event) &&
            !(
              event.target instanceof Element &&
              event.target.closest('[data-native-chat-prompt-editor], .xterm, .monaco-editor textarea.inputarea')
            )))
      )
        return;
      event.preventDefault();
      setOpen(!open);
    });
  }, [available, open, setOpen]);
  useEffect(() => {
    if (!available && open) setOpen(false);
  }, [available, open, setOpen]);
  if (!project || !recent) return null;
  const launch = (item: QuickCommand) => {
    setOpen(false);
    run(item, group.id);
  };
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor className="pointer-events-none absolute right-6 bottom-0" />
        <PopoverContent
          aria-label="快捷命令"
          tone="menu"
          align="end"
          sideOffset={6}
          className="w-120 max-w-[calc(100vw-1rem)]"
          onOpenAutoFocus={(e) => {
            const panel = e.target as HTMLElement;
            const target = panel.querySelector<HTMLElement>('input,[role=listbox]');
            if (target) {
              e.preventDefault();
              target.focus();
              panel.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
            }
          }}
          onCloseAutoFocus={(e) => {
            if (editor) e.preventDefault();
          }}
        >
          <QuickCommandList
            commands={commands}
            recent={recent}
            run={launch}
            edit={(current) => {
              setOpen(false);
              setEditor(current);
            }}
          />
        </PopoverContent>
      </Popover>
      {editor && <QuickCommandDialog current={editor} project={project} close={() => setEditor(undefined)} />}
    </>
  );
}
