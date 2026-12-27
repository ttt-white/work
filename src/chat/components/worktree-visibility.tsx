import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useRef, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { Ellipsis, Search, Trash2, X } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { useShell } from '@/chat/store';
import {
  isExternal,
  normalizeSourceRoot,
  sourceVisible,
  visibilityOptions,
  type WorktreeVisibility,
} from '@/chat/lib/sidebar-worktrees';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import type { BoardProject } from '@/chat/lib/workspace-board';

const builtins: Record<string, { name: string; hint: string }> = {
  claude: { name: 'Claude Code', hint: '.claude/worktrees/*' },
  gsd: { name: 'GSD', hint: '.gsd-workspaces/*' },
  other: { name: '其他位置', hint: '所列来源之外' },
};
const sources = (roots: string[]) => ['claude', 'gsd', ...new Set(roots), 'other'];
const describe = (key: string) =>
  builtins[key] ?? { name: key.split('/').at(-1) || '自定义位置', hint: key.replace(/\/+$/, '') + '/*' };
type Change = (patch: (prev: WorktreeVisibility) => WorktreeVisibility) => void;
function toggle(key: string, shown?: boolean) {
  return (prev: WorktreeVisibility) => {
    const enabled = { ...prev.enabled };
    if (shown === undefined) delete enabled[key];
    else enabled[key] = shown;
    return { ...prev, enabled };
  };
}
function remove(key: string) {
  return (prev: WorktreeVisibility) => ({ ...toggle(key)(prev), roots: prev.roots.filter((item) => item !== key) });
}

function SourceForm({
  roots,
  change,
  footer = false,
  disabled = false,
}: {
  roots: string[];
  change: Change;
  footer?: boolean;
  disabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(!footer);
  const [error, setError] = useState('');
  const [path, setPath] = useState('');
  const reset = () => {
    setPath('');
    setError('');
    setExpanded(!footer);
  };
  return !expanded ? (
    <Button type="button" variant="ghost-muted" size="xs" disabled={disabled} onClick={() => setExpanded(true)}>
      添加位置
    </Button>
  ) : (
    <form
      data-add-source-form=""
      className="w-full space-y-1"
      onSubmit={(event) => {
        event.preventDefault();
        const root = normalizeSourceRoot(path);
        if (!root) return setError('请输入此主机上的绝对路径');
        if (roots.includes(root)) return setError('此位置已在列表中');
        if (roots.length >= 32) return setError('请先移除一个自定义位置再添加新位置');
        change((prev) => ({ ...prev, roots: [...prev.roots, root], enabled: { ...prev.enabled, [root]: false } }));
        reset();
      }}
    >
      {!footer ? (
        <label htmlFor="worktree-source" className="text-xs font-medium">
          工作树根目录
        </label>
      ) : null}
      <div className="flex items-center gap-2">
        <Input surface="plain"
          autoFocus={footer}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          className="border-input bg-background focus-visible:ring-ring h-8 min-w-0 flex-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-1"
          id="worktree-source"
          aria-label="工作树根目录"
          placeholder="工作树根目录"
          value={path}
          onChange={(event) => {
            setPath(event.target.value);
            setError('');
          }}
          onKeyDown={(event) => {
            if (footer && event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              reset();
            }
          }}
        />
        {footer ? (
          <Button type="button" size="xs" variant="ghost" onClick={reset}>
            取消
          </Button>
        ) : null}
        <Button type="submit" size="xs" variant="outline" disabled={disabled}>
          添加
        </Button>
      </div>
      {error ? (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : !footer ? (
        <p className="text-muted-foreground text-xs">Work 会识别此文件夹下的工作树</p>
      ) : null}
    </form>
  );
}

export function WorktreeVisibilitySettings({ catalog }: { catalog: WorktreeCatalog }) {
  const { globalVisibility: defaults, updateGlobalVisibility: change } = catalog;
  return (
    <section
      id="general-worktree-visibility"
      tabIndex={-1}
      className="border-border bg-background grid min-w-0 scroll-m-4 gap-2 rounded-xl border p-4"
    >
      <div className="space-y-1">
        <h3 className="text-sm font-medium">来源</h3>
        <p className="text-muted-foreground text-xs">已启用来源的当前及未来工作树会显示在侧边栏中</p>
      </div>
      <div className="border-border bg-muted/30 divide-border divide-y overflow-hidden rounded-lg border">
        {sources(defaults.roots).map((key) => {
          const { name, hint } = describe(key);
          return (
            <div
              key={key}
              data-source-row={key}
              className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-2 px-2.5 py-2"
            >
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium">{name}</span>
                <span className="text-muted-foreground block truncate text-xs" ref={titleOnOverflow(hint)}>
                  {hint}
                </span>
              </span>
              <span className="flex items-center gap-1">
                {!builtins[key] ? (
                  <Button
                    type="button"
                    className="hover:text-destructive"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={'移除 ' + key}
                    onClick={() => change(remove(key))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
                <Switch
                  aria-label={builtins[key] ? name : key}
                  checked={!!defaults.enabled[key]}
                  onCheckedChange={(value) => change(toggle(key, value))}
                />
              </span>
            </div>
          );
        })}
      </div>
      <SourceForm roots={defaults.roots} change={change} />
    </section>
  );
}

export function WorktreeVisibilityDialog({
  catalog,
  project,
  close,
}: {
  catalog: WorktreeCatalog;
  project: BoardProject;
  close: () => void;
}) {
  const { actions } = useShell();
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const { globalVisibility: defaults } = catalog;
  const options = catalog.projectMeta[project.path]?.visibility ?? visibilityOptions(null);
  const roots = [...options.roots, ...defaults.roots];
  const all = catalog.allCards.filter(
    (tree) => tree.repository.path === project.path && isExternal(tree, catalog.details[tree.id]),
  );
  const hidden = all.filter((tree) => !sourceVisible(catalog.sources.get(tree.id) ?? 'other', options, defaults));
  const disabled = catalog.loading || catalog.writing;
  const failed =
    !disabled &&
    !catalog.data?.boards.some(
      (board) => board.repositoryPath === project.path || board.worktrees.some((tree) => tree.path === project.path),
    );
  const tokens = query.trim().normalize().toLowerCase().split(/\s+/);
  const matches = hidden.filter((tree) =>
    tokens.every((token) => [tree.name, tree.branch, tree.path].join(' ').normalize().toLowerCase().includes(token)),
  );
  const [order, setOrder] = useState<string[] | null>(null);
  const keys = sources(roots);
  if (!order && !disabled && !failed) {
    const occupied = new Set(hidden.map((tree) => catalog.sources.get(tree.id) ?? 'other'));
    setOrder([...keys.filter((key) => occupied.has(key)), ...keys.filter((key) => !occupied.has(key))]);
  }
  const rank = (key: string) => (order?.includes(key) ? order.indexOf(key) : keys.length);
  const change: Change = (patch) =>
    catalog.updateProjectMeta((prev) => {
      const current = prev[project.path];
      return { ...prev, [project.path]: { ...current, visibility: patch(current?.visibility ?? visibilityOptions(null)) } };
    });
  return (
    <Dialog.Root
      open
      onOpenChange={(opened) => {
        if (!opened) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
        <Dialog.Content
          className="work-dialog fixed top-1/2 left-1/2 z-[55] flex max-h-[64vh] w-[calc(100%-2rem)] max-w-[520px] -translate-1/2 flex-col"
          onEscapeKeyDown={(event) => {
            if (event.target instanceof Element && event.target.closest('[data-add-source-form]')) event.preventDefault();
          }}
        >
          <div className="flex min-w-0 items-baseline gap-2 pt-4 pr-12 pl-5">
            <Dialog.Title className="shrink-0 text-sm font-semibold">非 Work 工作树</Dialog.Title>
            <Dialog.Description className="text-muted-foreground min-w-0 truncate text-xs">
              {project.name} · <span aria-live="polite">{catalog.loading ? '检查中…' : '已隐藏 ' + hidden.length + ' 个'}</span>
            </Dialog.Description>
          </div>
          <Dialog.Close
            className="text-muted-foreground hover:text-foreground absolute top-4 right-4 cursor-pointer rounded-sm"
            aria-label="关闭"
          >
            <X className="size-4" />
          </Dialog.Close>
          {hidden.length >= 10 || query ? (
            <div className="relative mx-5 mt-3">
              <Search className="text-muted-foreground pointer-events-none absolute top-2 left-2.5 size-3.5" />
              <Input surface="plain"
                type="search"
                ref={search}
                className="border-input bg-background focus-visible:ring-ring h-8 w-full rounded-md border pl-8 text-xs outline-none focus-visible:ring-1"
                aria-label="搜索隐藏的工作树"
                placeholder={'搜索 ' + hidden.length + ' 个工作树…'}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    list.current?.querySelector<HTMLElement>('[data-row-key]')?.focus();
                  }
                }}
              />
            </div>
          ) : (
            <div className="h-2" />
          )}
          <div
            ref={list}
            className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-5 pb-1"
            onKeyDown={(event) => {
              if (
                (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
                event.defaultPrevented ||
                !(event.target instanceof Element) ||
                !event.currentTarget.contains(event.target)
              )
                return;
              const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-row-key]'));
              const index = rows.findIndex((row) => row.contains(event.target as Node));
              event.preventDefault();
              if (index === 0 && event.key === 'ArrowUp') search.current?.focus();
              else rows[index + (event.key === 'ArrowUp' ? -1 : 1)]?.focus();
            }}
          >
            {failed ? (
              <div role="alert" className="flex items-center justify-between gap-2 pt-2">
                <span className="text-destructive text-xs">无法列出此仓库的工作树</span>
                <Button size="xs" variant="ghost-muted" onClick={catalog.refresh}>
                  重试
                </Button>
              </div>
            ) : (!catalog.loading && !all.length) || (query.trim() && !matches.length) ? (
              <p className="text-muted-foreground pt-2 pb-1 text-xs">
                {query.trim() ? '没有匹配的工作树' : '未找到非 Work 工作树'}
              </p>
            ) : null}
            {keys
              .sort((a, b) => rank(a) - rank(b))
              .map((key) => {
                const trees = matches.filter((tree) => (catalog.sources.get(tree.id) ?? 'other') === key);
                if (query.trim() && !trees.length) return null;
                const { name, hint } = describe(key);
                const local = options.roots.includes(key);
                const shown = sourceVisible(key, options, defaults);
                const override = options.enabled[key] !== undefined && !local;
                const count = all.filter((tree) => (catalog.sources.get(tree.id) ?? 'other') === key).length;
                const toggleSource = (enabled: boolean) =>
                  change(toggle(key, !local && enabled === !!defaults.enabled[key] ? undefined : enabled));
                return (
                  <section key={key}>
                    <div
                      className="group bg-popover sticky top-0 z-10 -mx-2 pt-1.5 outline-none"
                      data-row-key={key}
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (!disabled && event.target === event.currentTarget && (event.key === ' ' || event.key === 'Enter')) {
                          event.preventDefault();
                          toggleSource(!shown);
                        }
                      }}
                    >
                      <div className="group-hover:bg-accent group-focus-visible:ring-ring/50 flex h-8 min-w-0 items-center gap-2 rounded-md px-2 group-focus-visible:ring-2 group-focus-visible:ring-inset">
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="truncate text-[13px] font-medium" title={hint}>
                            {builtins[key] ? name : key}
                          </span>
                          <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{count}</span>
                        </span>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              aria-label={name + ' 选项'}
                              size="icon-xs"
                              variant="ghost-muted"
                              className={
                                override
                                  ? ''
                                  : 'group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:hover)]:opacity-0'
                              }
                            >
                              {override ? <span className="bg-foreground size-1.5 rounded-full" /> : <Ellipsis />}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="max-w-80">
                            <DropdownMenuLabel>
                              <span className="font-mono font-normal break-all">{builtins[key] ? hint : key}</span>
                            </DropdownMenuLabel>
                            {!local ? (
                              <DropdownMenuItem disabled={disabled || !override} onSelect={() => change(toggle(key))}>
                                使用全局设置
                                <span className="text-muted-foreground ml-auto pl-4 text-xs">
                                  {defaults.enabled[key] ? '显示' : '隐藏'}
                                </span>
                              </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem
                              onSelect={() => {
                                close();
                                actions.openSettings('general', null, 'general-worktree-visibility');
                              }}
                            >
                              全局设置
                            </DropdownMenuItem>
                            {local ? (
                              <DropdownMenuItem variant="destructive" disabled={disabled} onSelect={() => change(remove(key))}>
                                移除自定义位置
                              </DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        <Switch
                          checked={shown}
                          disabled={disabled}
                          aria-label={'显示来自 ' + (builtins[key] ? name : key) + ' 的全部'}
                          onCheckedChange={toggleSource}
                        />
                      </div>
                    </div>
                    {trees.map((tree) => (
                      <div
                        key={tree.id}
                        data-row-key={tree.id}
                        tabIndex={0}
                        className="hover:bg-accent focus-visible:ring-ring/50 flex h-9 min-w-0 items-center gap-2 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-inset"
                        onKeyDown={(event) => {
                          if (event.target === event.currentTarget && event.key === 'Enter')
                            event.currentTarget.querySelector('button')?.click();
                        }}
                      >
                        <span className="shrink truncate text-[13px]">{tree.name}</span>
                        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs" ref={titleOnOverflow(tree.path)}>
                          {tree.path}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-muted"
                          disabled={disabled}
                          aria-label={'显示位于 ' + tree.path + ' 的 ' + tree.name}
                          onClick={() =>
                            catalog.updateDetails((current) => ({
                              ...current,
                              [tree.id]: { ...current[tree.id], imported: true },
                            }))
                          }
                        >
                          显示
                        </Button>
                      </div>
                    ))}
                  </section>
                );
              })}
          </div>
          <div className="flex min-w-0 justify-end px-5 pt-1.5 pb-3">
            <SourceForm footer disabled={disabled} roots={roots} change={change} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
