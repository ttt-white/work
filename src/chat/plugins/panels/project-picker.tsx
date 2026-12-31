import { Check, ChevronDown, Folder, FolderOpen, LoaderCircle, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { PluginRef } from '../../../mygo';
import { sidebarLayoutKey, sidebarPreferences } from '../../features/sidebar/lib/sidebar-projects';
import { useSidebarPreferences } from '../../shared/lib/use-sidebar-preferences';
import { useSidebarProjects } from '../../features/sidebar/lib/use-sidebar-projects';
import { useShellActions } from '../../store';
import { Button } from '../../ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '../../ui/command';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { grantPluginAccess, pluginError } from '../client';
import { permissions } from '../model';
import type { ProjectControl } from './use-plugin-projects';

export function ProjectPicker(props: ProjectControl) {
  const { name, path, open, expanded, anchor, close } = props;
  return (
    <div className="max-w-[26%] min-w-0 pr-1 [--app-region:no-drag] max-[680px]:max-w-36">
      <Popover open={expanded} onOpenChange={(value) => (value ? open() : close())}>
        {anchor && <PopoverAnchor virtualRef={{ current: anchor }} />}
        <PopoverTrigger asChild>
          <Button
            size="toolbar"
            variant="ghost-muted"
            className="max-w-full max-[560px]:px-1"
            title={path || '选择工作区项目'}
            aria-label={'切换工作区项目 · ' + (name || '未选择')}
            aria-haspopup="listbox"
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' || expanded || event.nativeEvent.isComposing) return;
              event.preventDefault();
              open();
            }}
          >
            <FolderOpen className="size-3.5" />
            <span className="truncate max-[510px]:hidden">{name || '选择项目'}</span>
            <ChevronDown className="size-3.5" />
          </Button>
        </PopoverTrigger>
        {expanded && <ProjectOptions {...props} />}
      </Popover>
    </div>
  );
}

function ProjectOptions({ catalog, target, blocked, anchor, close }: ProjectControl) {
  const actions = useShellActions();
  const [layout] = useSidebarPreferences(sidebarLayoutKey, sidebarPreferences);
  const { sortedProjects } = useSidebarProjects(catalog, layout);
  const [busy, pending] = useState('');
  const [error, fail] = useState('');
  const disabled = !!busy || catalog.locked || blocked;
  const current = target.scope.project;
  async function choose(path: string) {
    if (disabled) return;
    if (path === current) return close();
    pending(path);
    fail('');
    try {
      if (!(await actions.switchPluginProject(target, path))) throw new Error('无法切换项目，请检查项目是否仍可用。');
      close();
    } catch (cause) {
      fail(pluginError(cause));
    } finally {
      pending('');
    }
  }
  return (
    <PopoverContent
      role="region"
      aria-label="工作区项目"
      align={anchor ? 'start' : 'end'}
      collisionPadding={8}
      data-plugin-project-picker=""
      onEscapeKeyDown={(event) => {
        if (event.isComposing || busy) event.preventDefault();
      }}
      onInteractOutside={(event) => {
        if (busy) event.preventDefault();
      }}
      className="plugin-security-chrome bg-popover flex max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] flex-col p-0"
      onCloseAutoFocus={(event) => {
        if (!anchor?.frame.isConnected) return;
        event.preventDefault();
        anchor.frame.contentWindow?.focus();
      }}
    >
      <Command
        className="h-auto min-h-0"
        loop
        defaultValue={current}
        label="搜索工作区项目"
        filter={(value, search, keywords) =>
          [value, ...(keywords ?? [])].some((word) => word.toLowerCase().includes(search.trim().toLowerCase())) ? 1 : 0
        }
      >
        <CommandInput variant="picker" placeholder="搜索项目名称或路径" />
        <CommandList className="min-h-0 scroll-py-1" label="工作区项目">
          <CommandEmpty className="py-4 text-xs">
            {sortedProjects.length ? '没有匹配的项目' : '请先在工作区添加项目'}
          </CommandEmpty>
          <CommandGroup>
            {sortedProjects.map(({ path, name }) => (
              <CommandItem
                key={path}
                value={path}
                keywords={[name]}
                title={path}
                disabled={disabled}
                aria-current={path === current ? 'true' : undefined}
                onSelect={() => void choose(path)}
                className="gap-2 px-2 py-1.5 text-[13px]"
              >
                <Folder className="text-muted-foreground size-3.5" />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{name}</span>
                  <span className="text-muted-foreground truncate text-xs">{path}</span>
                </span>
                {path === busy ? (
                  <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
                ) : (
                  path === current && <Check className="size-3.5" />
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
      {blocked && (
        <p role="status" className="text-status-warning-text border-t px-3 py-2 text-xs leading-5">
          请先保存或放弃未保存的修改，并结束当前操作。
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive border-t px-3 py-2 text-xs wrap-anywhere">
          {error}
        </p>
      )}
    </PopoverContent>
  );
}

// Keep consent in Work's chrome. Switching a workspace never grants access.
export function ProjectAccess({ name, scope, missing }: { name: string; scope: PluginRef; missing: string[] }) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  async function allow(caps: string[]) {
    if (busy || !scope.identity || document.hidden) return;
    setBusy(true);
    fail('');
    try {
      await grantPluginAccess(scope, caps);
    } catch (cause) {
      fail(pluginError(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="插件统一授权"
      className="plugin-security-chrome bg-muted/50 flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs"
    >
      <ShieldCheck className="size-4 shrink-0" />
      <div className="min-w-0 flex-1 basis-52 leading-5">
        <p className="font-medium wrap-anywhere">
          {name} · {scope.key} · Work 已加入及以后加入的全部项目
        </p>
        {missing.map((cap) => (
          <p className="text-muted-foreground" key={cap}>
            {permissions[cap]}
          </p>
        ))}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
      {missing.includes('workspace:read') && missing.length > 1 && (
        <Button variant="outline" size="sm" disabled={busy || !scope.identity} onClick={() => void allow(['workspace:read'])}>
          允许读取全部 Work 项目
        </Button>
      )}
      <Button size="sm" disabled={busy || !scope.identity} onClick={() => void allow(missing)}>
        {busy && <LoaderCircle className="size-3.5 motion-safe:animate-spin" />}
        {missing.length === 1 && missing[0] === 'testing:trial' ? '允许网页试跑' : '允许全部 Work 项目'}
      </Button>
    </section>
  );
}
