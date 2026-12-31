import { useCallback, useMemo } from 'react';
import { ChevronDown, GitBranch, Plus, Settings } from 'lucide-react';
import { shortPath } from '@/chat/features/automations/lib/automations';
import { resolveProjectMarks } from '@/chat/shared/lib/repo-mark';
import { branchOptions } from '@/chat/features/source-control/lib/source-control';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/chat/ui/collapsible';
import { SearchPicker } from '@/chat/ui/search-picker';
import { SelectField } from '@/chat/ui/select';
import { Switch } from '@/chat/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { AppService } from '@/mygo';
import { ProjectBadge } from '../../workspace/components/project-icon';
import { AgentLaunchPicker } from './agent-picker';
import { Field } from './editor-fields';
import { Precheck, Schedule, SchedulePreview, type useSchedulePreview, type EditorProps, type ScheduleProps } from './schedule';
import { automationHost, hint } from './shared';

type SettingsProps = ScheduleProps & {
  requiresReview: boolean;
  workspaceInvalid: boolean;
  preview: ReturnType<typeof useSchedulePreview>;
  catalog: WorktreeCatalog;
  leave: (after: () => void) => void;
};
export function useProjectPickerItems(catalog: WorktreeCatalog) {
  const { shell } = useShell();
  return useMemo(() => {
    const rows = shell.workspace.recent
      .filter((p) => !catalog.byPath.get(p.path) || catalog.byPath.get(p.path)?.repository.path === p.path)
      .map((p) => ({ ...p, name: catalog.projectMeta[p.path]?.displayName || p.name || shortPath(p.path) }));
    const marks = resolveProjectMarks(rows);
    return rows.map((p) => ({
      id: p.path,
      label: p.name,
      keywords: [p.path, p.branch],
      icon: <ProjectBadge meta={catalog.projectMeta[p.path]} mark={marks.get(p.path)} />,
      ...(rows.some((q) => q !== p && p.name === q.name) ? { detail: p.path } : {}),
    }));
  }, [shell.workspace.recent, catalog.projectMeta, catalog.byPath]);
}
function ProjectPicker({ c, update, catalog, leave }: SettingsProps) {
  const { shell, actions } = useShell();
  const projects = useProjectPickerItems(catalog);
  const pick = (id: string) => {
    if (id === c.projectPath) return;
    update({ projectPath: id, workspacePath: id, baseBranch: '', setupHash: '', workspaceMode: 'existing', reuseSession: false });
  };
  const add = () => void actions.chooseProject(pick).then(() => catalog.refresh());
  return (
    <Field label="项目">
      <SearchPicker
        label="项目"
        placeholder="搜索项目…"
        empty="没有匹配的项目"
        items={projects}
        value={c.projectPath}
        change={pick}
        missing={c.projectPath ? shortPath(c.projectPath) + '（不可用）' : '选择项目'}
        actions={[
          { id: 'add', icon: <Plus />, label: '添加项目', disabled: shell.workspaceBusy || shell.gitBusy, action: add },
          {
            id: 'manage',
            icon: <Settings />,
            label: '管理项目',
            disabled: !projects.length,
            action: () => leave(() => actions.openSettings('project', c.projectPath || null)),
          },
        ]}
      />
    </Field>
  );
}
function Workspace({ c, update, catalog, workspaceInvalid }: SettingsProps) {
  const { shell } = useShell();
  const project = shell.workspace.recent.find((p) => p.path === c.projectPath);
  const board = catalog.data?.boards.find((b) => b.repositoryPath === c.projectPath);
  const branches = branchOptions(board?.branches ?? []);
  const newTree = c.workspaceMode === 'new_per_run';
  const paths = board?.worktrees.filter((t) => t.path !== c.projectPath) ?? [];
  const branch = project?.branch || project?.name || shortPath(c.projectPath);
  const icon = <GitBranch className="text-muted-foreground size-3.5 shrink-0" />;
  const reuseBlocked = c.surface === 'terminal' && !!c.extraAgentArgs.trim();
  return (
    <>
      <Field label="工作区" help="工作树在选定的工作区中运行。新运行每次都会从选定的分支创建一个新的工作区。">
        <div className="grid min-w-0 gap-2">
          <ToggleGroup
            type="single"
            aria-label="工作区"
            variant="segmented-card"
            size="sm"
            spacing={1}
            value={c.workspaceMode}
            onValueChange={(workspaceMode) => {
              if (!workspaceMode) return;
              const create = workspaceMode === 'new_per_run';
              update({
                workspaceMode,
                baseBranch: create ? c.baseBranch || board?.defaultBase || branches[0]?.ref || '' : c.baseBranch,
                workspacePath: c.workspacePath || c.projectPath,
                setupHash: '',
                reuseSession: false,
              });
            }}
          >
            <ToggleGroupItem value="existing">工作树</ToggleGroupItem>
            <ToggleGroupItem value="new_per_run" disabled={!branches.length}>
              新运行
            </ToggleGroupItem>
          </ToggleGroup>
          {newTree ? (
            <SearchPicker
              key={c.projectPath}
              invalid={workspaceInvalid}
              label="基础分支"
              placeholder="搜索分支…"
              empty="没有匹配的分支"
              items={branches.map((b) => ({ id: b.ref, label: b.label, icon }))}
              value={c.baseBranch}
              missing={c.baseBranch || '选择基础分支'}
              change={(baseBranch) => update({ baseBranch, setupHash: '' })}
            />
          ) : (
            <SearchPicker
              invalid={workspaceInvalid}
              label="目标工作区"
              placeholder="搜索工作区…"
              empty="没有匹配的工作区"
              items={[
                ...(project ? [{ id: project.path, label: branch, icon, keywords: [project.path, project.name] }] : []),
                ...paths.map((t) => ({
                  id: t.path,
                  label: t.name || t.branch || shortPath(t.path),
                  icon,
                  keywords: [t.path, t.branch],
                  ...(t.branch && t.name && t.name !== t.branch ? { detail: t.branch } : {}),
                })),
              ]}
              value={c.workspacePath}
              missing={c.workspacePath ? shortPath(c.workspacePath) + '（不可用）' : '选择工作区'}
              change={(workspacePath) => update({ workspacePath })}
            />
          )}
          {workspaceInvalid && (
            <span role="alert" className="text-destructive text-xs">
              {newTree ? '请选择基础分支' : '请选择工作区'}
            </span>
          )}
        </div>
      </Field>
      <Field
        label="会话"
        help={
          reuseBlocked
            ? '附加的终端启动参数需要新会话。'
            : c.surface === 'terminal'
              ? '复用上一次运行的专用终端。如果终端已关闭或被接管，将新建终端。'
              : '复用上次运行的聊天上下文。无法续接时会启动新会话。'
        }
      >
        <ToggleGroup
          type="single"
          aria-label="会话"
          size="sm"
          spacing={1}
          variant="segmented-card"
          value={!newTree && c.reuseSession ? 'reuse' : 'fresh'}
          onValueChange={(value) => {
            if (value)
              update({
                reuseSession: value === 'reuse',
                ...(value === 'reuse' && newTree
                  ? { workspaceMode: 'existing', workspacePath: c.workspacePath || c.projectPath, setupHash: '' }
                  : {}),
              });
          }}
        >
          <ToggleGroupItem value="fresh">新会话</ToggleGroupItem>
          <ToggleGroupItem value="reuse" disabled={reuseBlocked}>
            复用
          </ToggleGroupItem>
        </ToggleGroup>
      </Field>
    </>
  );
}
function Setup({ c, update }: EditorProps) {
  const setup = useScopedRead(
    !!c.projectPath && !!c.baseBranch,
    useCallback(
      (signal: AbortSignal) => AppService.previewAutomationSetup.with({ signal })(c.projectPath, c.baseBranch),
      [c.projectPath, c.baseBranch],
    ),
    null,
  );
  return (
    <>
      {setup.loading ? (
        <p className={hint}>正在检查初始化脚本…</p>
      ) : setup.error ? (
        <p className={hint}>无法预览初始化脚本。{setup.error}</p>
      ) : setup.value?.hash ? (
        <Collapsible className="mt-1">
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="group -ml-2 text-xs">
              高级 <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent animation="height">
            <div className="space-y-1 px-1 pt-2">
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  className="rounded-[3px] data-[state=checked]:border-emerald-500/60 data-[state=checked]:bg-emerald-500 data-[state=checked]:text-white"
                  checked={c.setupHash === setup.value.hash}
                  onCheckedChange={(yes) => update({ setupHash: yes === true ? (setup.value?.hash ?? '') : '' })}
                />
                为每个新工作区运行初始化脚本
              </label>
              <p className="text-muted-foreground pl-6 text-xs">请核对基础分支的 orca.yaml。脚本将在执行主机的新工作树中运行。</p>
              <pre className="bg-muted ml-6 max-h-36 overflow-auto rounded p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text">
                {setup.value.command}
              </pre>
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      {c.setupHash && !setup.loading && c.setupHash !== setup.value?.hash && (
        <div className={hint}>
          原先确认的脚本已变化或不可用。
          <Button size="xs" variant="outline" onClick={() => update({ setupHash: '' })}>
            取消原授权
          </Button>
        </div>
      )}
    </>
  );
}
export function EditorSettings(props: SettingsProps) {
  const { shell } = useShell();
  const { c, update } = props;
  return (
    <aside
      aria-label="自动化设置"
      className="border-border/50 bg-muted/20 scrollbar-sleek flex w-[320px] shrink-0 flex-col gap-3 overflow-auto border-l px-3 py-3 @max-[35rem]:w-full @max-[35rem]:overflow-visible @max-[35rem]:border-t @max-[35rem]:border-l-0"
    >
      {c.surface !== 'build' && c.surface !== 'plugin' && (
        <Field label="智能体">
          <AgentLaunchPicker
            inlineSurface
            c={c}
            update={(patch) =>
              update({
                ...patch,
                ...((patch.surface ?? c.surface) === 'terminal' && (patch.extraAgentArgs ?? c.extraAgentArgs).trim()
                  ? { reuseSession: false }
                  : {}),
              })
            }
          />
        </Field>
      )}
      <Field label="主机">
        <div className="text-[13px] font-medium wrap-anywhere">{automationHost.name}</div>
        {!shell.workspace.recent.length && !c.projectPath ? (
          <p className="text-destructive text-xs wrap-anywhere">{automationHost.name} 上尚未设置项目，请先添加一个项目。</p>
        ) : (
          <p className="text-muted-foreground text-xs wrap-anywhere">由 {automationHost.name} 存储和调度</p>
        )}
      </Field>
      <ProjectPicker {...props} />
      {c.surface !== 'build' && c.surface !== 'plugin' && <Workspace {...props} />}
      <Schedule {...props} />
      {c.surface !== 'build' && c.surface !== 'plugin' && <Precheck c={c} update={update} />}
      {c.workspaceMode === 'new_per_run' && <Setup c={c} update={update} />}
      {!props.requiresReview && (
        <Field label="定时运行失败重试">
          <SelectField
            label="自动重试次数"
            value={String(c.retries ?? 0)}
            options={{ 0: '关闭', 1: '最多一次', 2: '最多两次' }}
            change={(v) => update({ retries: Number(v) })}
          />
          <p className={hint}>
            仅在确认任务可重复执行后开启。只重试现有工作区内的新聊天，允许编辑、复用会话、有前置命令或插件动作时不重试。手动运行和重启后不重发。
          </p>
        </Field>
      )}
      <SchedulePreview {...props} />
      <label className="flex items-center justify-between gap-2 text-xs font-medium">
        启用自动化
        <Switch aria-label="启用自动化" checked={c.enabled} onCheckedChange={(enabled) => update({ enabled })} />
      </label>
    </aside>
  );
}
