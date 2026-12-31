import type { SidebarOptionsProps } from './sidebar-options';
import { Button } from '@/chat/ui/button';
import { useEffect, useRef, useState } from 'react';
import { GitBranch, GitCommitHorizontal, Moon, X, type LucideIcon } from 'lucide-react';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/chat/ui/dropdown-menu';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { groupingLabels, sortingLabels, type SidebarView } from '@/chat/features/sidebar/lib/sidebar-sections';
import type { BoardProject } from '@/chat/features/workspace/lib/workspace-board';
import { cn } from '@/lib/class-names';

const projectSort = { manual: '手动', recent: '最近' } as const;
const keepOpen = (event: Event) => event.preventDefault();
function Choice<T extends string>({
  label,
  value,
  labels,
  descriptions,
  change,
}: {
  label: string;
  value: T;
  labels: Record<T, string>;
  descriptions: Partial<Record<T, string>>;
  change: (value: T) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger aria-label={label}>
        <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
          {label}
          <span className="text-muted-foreground truncate text-[11px] font-medium">{labels[value]}</span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-44" collisionPadding={8}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(v) => {
            if (Object.hasOwn(labels, v)) change(v as T);
          }}
        >
          {(Object.keys(labels) as T[]).map((id) => {
            return (
              <DropdownMenuRadioItem value={id} key={id} aria-description={descriptions[id]} onSelect={keepOpen}>
                {labels[id]}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function projectLabel(row: BoardProject, projects: BoardProject[]) {
  if (!projects.some((other) => row.path !== other.path && other.name === row.name)) return row.name;
  const parts = row.path.split(/[\\/]/).filter(Boolean);
  return (parts.at(-2) ?? '') + '/' + row.name;
}
function ProjectFilter({ view, change, projects }: Pick<SidebarOptionsProps, 'view' | 'change' | 'projects'>) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const selected = projects.filter((p) => view.projects.includes(p.path));
  const clear = (id: string) => change({ projects: view.projects.filter((path) => path !== id) });
  const placeholder = selected.length ? '添加项目...' : '筛选项目...';
  const choose = (path: string) => {
    if (!view.projects.includes(path)) change({ projects: [...view.projects, path] });
    setQuery('');
    input.current?.focus();
  };
  return (
    <>
      <div className="flex items-center justify-between px-2 py-1 text-[11px]">
        <span className="text-muted-foreground font-semibold">
          项目{selected.length ? <span className="text-foreground ml-1.5 font-medium">· {selected.length}</span> : null}
        </span>
        <Button
          variant="plain"
          type="button"
          className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-full px-2 py-0.5 font-medium disabled:opacity-40"
          disabled={!selected.length}
          onClick={() => change({ projects: [] })}
        >
          清除
        </Button>
      </div>
      <Command
        className="h-auto bg-transparent"
        filter={(_value, search, keywords) => {
          const q = search.trim().normalize().toLowerCase();
          if (!q) return 1;
          const [name = '', path = ''] = keywords ?? [];
          const byName = name.normalize().toLowerCase().indexOf(q);
          if (byName >= 0) return 2 + 1 / (byName + 1);
          const byPath = path.normalize().toLowerCase().indexOf(q);
          return byPath >= 0 ? 1 + 1 / (byPath + 1) : 0;
        }}
      >
        {selected.length ? (
          <div className="scrollbar-sleek border-border/70 bg-muted/25 mx-1 mb-1 flex max-h-16 flex-wrap gap-1 overflow-y-auto rounded-[7px] border p-1">
            {selected.map((p) => (
              <span
                key={p.path}
                className="border-border/70 bg-background inline-flex h-5 max-w-full items-center gap-1 rounded-md border px-1.5 text-[11px]"
              >
                <span className="max-w-32 truncate">{projectLabel(p, projects)}</span>
                <Button
                  variant="plain"
                  type="button"
                  className="text-muted-foreground hover:bg-muted hover:text-foreground -mr-1 inline-flex size-4 items-center justify-center rounded-full"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => clear(p.path)}
                  tooltip
                  aria-label={'删除 ' + p.name + ' 筛选条件'}
                >
                  <X className="size-2.5" strokeWidth={2.5} />
                </Button>
              </span>
            ))}
          </div>
        ) : null}
        <CommandInput
          ref={input}
          value={query}
          onValueChange={setQuery}
          placeholder={placeholder}
          aria-label={placeholder}
          className="h-8 py-0 text-xs"
          wrapperClassName="mx-1 rounded-[7px] border border-border/70 px-2 py-0"
          iconClassName="size-3.5"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) {
              event.stopPropagation();
              return;
            }
            if (event.key === 'Backspace' && !query && selected.length) {
              event.preventDefault();
              clear(selected.at(-1)!.path);
            }
            if (event.key === 'ArrowLeft' && event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0)
              return;
            if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) event.stopPropagation();
          }}
        />
        <CommandList className="max-h-48 py-1">
          <CommandEmpty className="py-4 text-[11px]">{selected.length ? '没有匹配的未选择项目' : '没有匹配的项目'}</CommandEmpty>
          {projects
            .filter((p) => !view.projects.includes(p.path))
            .map((p) => (
              <CommandItem
                key={p.path}
                value={p.path}
                keywords={[p.name, p.path]}
                onSelect={() => choose(p.path)}
                className="mx-1 my-0.5 rounded-lg px-2 py-1 text-xs leading-5 font-medium data-[selected=true]:bg-(--work-selection) data-[selected=true]:text-(--work-selection-foreground)"
              >
                <span className="truncate" aria-description={p.path}>
                  {projectLabel(p, projects)}
                </span>
              </CommandItem>
            ))}
        </CommandList>
      </Command>
    </>
  );
}

function CardDisplay({ view, change, projects, hasGroups }: SidebarOptionsProps) {
  const git = projects.some((p) => !!p.branch),
    folders = projects.some((p) => !p.branch);
  const identity = hasGroups || (folders && git) ? '分支 / 文件夹路径' : folders ? '文件夹路径' : '分支';
  const property = (
    key: 'hideProjectIcon' | 'hideProjectName' | 'hideBranch' | 'hideNotes' | 'hideAgents' | 'showModels' | 'hidePorts',
    label: string,
  ) => (
    <DropdownMenuCheckboxItem
      checked={key === 'showModels' ? view[key] : !view[key]}
      onCheckedChange={() => change({ [key]: !view[key] })}
      onSelect={keepOpen}
    >
      {label}
    </DropdownMenuCheckboxItem>
  );
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>卡片显示</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-max max-w-56 min-w-44" collisionPadding={8}>
        <DropdownMenuLabel className="pl-8">工作区</DropdownMenuLabel>
        {view.group !== 'repo' ? property('hideProjectIcon', '项目图标') : null}
        {projects.length > 1 ? property('hideProjectName', '项目名称') : null}
        {property('hideBranch', identity)}
        <DropdownMenuLabel className="mt-0.75 pl-8">链接</DropdownMenuLabel>
        {property('hideNotes', '笔记')}
        <DropdownMenuLabel className="mt-0.75 pl-8">智能体</DropdownMenuLabel>
        {property('hideAgents', '状态')}
        {property('showModels', '模型')}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="mt-2 pl-8">更多</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-max max-w-56 min-w-44" collisionPadding={8}>
            <DropdownMenuLabel className="pl-8">详情</DropdownMenuLabel>
            {property('hidePorts', '端口')}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export default function OptionsContent(props: SidebarOptionsProps & { clearProjects: boolean }) {
  const { view, projects, change } = props;
  const { clearProjects } = props;
  const selected = projects.filter((p) => view.projects.includes(p.path));
  const filter = (id: 'hideSleeping' | 'hideDetached' | 'hidePrimary' | 'exceptDefault', label: string, Icon: LucideIcon) => {
    const indent = id === 'exceptDefault';
    return (
      <DropdownMenuItem
        role="menuitemcheckbox"
        aria-checked={view[id]}
        aria-label={indent ? '隐藏休眠工作区时仍显示默认分支' : label}
        onSelect={(e) => {
          e.preventDefault();
          change({ [id]: !view[id] });
        }}
        onPointerUp={(e) => {
          if (e.pointerType === 'mouse') e.preventDefault();
        }}
        className={cn('items-start justify-between', indent ? 'pl-7' : 'pl-2')}
      >
        <span className={cn('inline-flex items-start gap-2', indent && 'text-muted-foreground')}>
          <Icon className="mt-0.5 size-3.5" />
          {label}
        </span>
        <span
          aria-hidden
          className={cn(
            'mt-0.5 inline-flex h-3.5 w-6 items-center rounded-full p-0.5 transition-colors',
            view[id] ? 'bg-primary' : 'bg-muted-foreground/30',
          )}
        >
          <span
            className={cn('bg-background size-2.5 rounded-full shadow-xs transition-transform', view[id] && 'translate-x-2.5')}
          />
        </span>
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenuContent
      side="right"
      align="start"
      sideOffset={8}
      collisionPadding={8}
      className="w-72 max-w-[calc(100vw-16px)] pb-2"
      aria-label="工作区选项"
      data-workspace-options=""
    >
      {clearProjects ? (
        <>
          <DropdownMenuItem onSelect={() => change({ projects: [] })}>清除项目筛选</DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      {projects.length > 1 ? (
        <>
          <DropdownMenuLabel>选择范围</DropdownMenuLabel>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger aria-label="项目">
              <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                项目
                <span className="text-muted-foreground min-w-0 truncate text-[11px] font-medium">
                  {!selected.length
                    ? '所有项目'
                    : selected.length === 1
                      ? projectLabel(selected[0]!, projects)
                      : selected.length + ' 个项目'}
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64" collisionPadding={8}>
              <ProjectFilter {...props} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
        </>
      ) : null}
      <DropdownMenuLabel>分组依据</DropdownMenuLabel>
      <div className="px-2 pt-0.5 pb-1">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="分组依据"
          value={view.group}
          className="h-6 w-full justify-stretch"
          onValueChange={(key) => {
            if (key) change({ group: key as SidebarView['group'] });
          }}
        >
          {(Object.keys(groupingLabels) as SidebarView['group'][]).map((id) => (
            <ToggleGroupItem
              key={id}
              value={id}
              onPointerDownCapture={(e) => {
                if (e.button === 0) change({ group: id });
              }}
              className="data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground h-6 grow basis-0 px-1 text-[10px] data-[state=on]:font-semibold"
            >
              {groupingLabels[id]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <DropdownMenuSeparator />
      <Choice
        label="排序方式"
        value={view.sort}
        labels={sortingLabels}
        descriptions={{ smart: '需要关注的智能体，然后是最近的活动', manual: '拖动工作区以将它们排列在每个组中' }}
        change={(sort) => change({ sort })}
      />
      {view.group === 'repo' ? (
        <Choice
          label="项目排序"
          value={view.projectOrder}
          labels={projectSort}
          descriptions={{ manual: '拖动项目进行排列', recent: '最近的工作区活动' }}
          change={(projectOrder) => change({ projectOrder })}
        />
      ) : null}
      <CardDisplay {...props} />
      <DropdownMenuSeparator />
      <div className="text-muted-foreground px-2 py-1 text-[11px] font-semibold">筛选条件</div>
      {filter('hideSleeping', '隐藏休眠项', Moon)}
      {view.hideSleeping ? filter('exceptDefault', '默认分支除外', GitBranch) : null}
      {filter('hidePrimary', '隐藏默认分支', GitBranch)}
      {filter('hideDetached', '隐藏分离 HEAD', GitCommitHorizontal)}
    </DropdownMenuContent>
  );
}
