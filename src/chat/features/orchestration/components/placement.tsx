import { useCallback, useState } from 'react';
import { GitBranch, GitFork } from 'lucide-react';
import { AppService, type WorkerTask } from '@/mygo';
import { shortPath } from '@/chat/features/automations/lib/automations';
import { branchOptions } from '@/chat/features/source-control/lib/source-control';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { Checkbox } from '@/chat/ui/checkbox';
import { SearchPicker } from '@/chat/ui/search-picker';
import { useProjectPickerItems } from '../../automations/components/editor-settings';
import { hint } from '../../automations/components/shared';

export function SetupConsent({
  project,
  base,
  hash,
  change,
  group = false,
}: {
  project: string;
  base: string;
  hash: string;
  change: (hash: string) => void;
  group?: boolean;
}) {
  const [version, check] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) => AppService.previewAutomationSetup.with({ signal })(project, base),
    [project, base],
  );
  const { value, loading, error } = useScopedRead(!!base && (version > 0 || !!hash), load, version);
  return (
    <div className="grid min-w-0 gap-2">
      <Button type="button" size="sm" variant="outline" disabled={!base || loading} onClick={() => check((n) => n + 1)}>
        {loading ? '正在检查…' : '检查初始化脚本'}
      </Button>
      {value?.hash ? (
        <>
          <pre className="bg-muted max-h-36 overflow-auto rounded-md p-2 font-mono text-xs whitespace-pre-wrap select-text">
            {value.command}
          </pre>
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={hash === value.hash} onCheckedChange={(yes) => change(yes === true ? value.hash : '')} />
            {group ? '允许在每个新工作树执行此脚本' : '允许在此工作树执行脚本'}
          </label>
        </>
      ) : (
        value && <p className={hint}>没有初始化脚本</p>
      )}
      {error && (
        <p className="text-destructive text-xs wrap-anywhere" role="alert">
          {error}
        </p>
      )}
      {hash && !loading && hash !== value?.hash && (
        <div className="text-destructive flex flex-wrap items-center gap-2 text-xs">
          原脚本已变更或无法核对
          <Button size="xs" variant="outline" onClick={() => change('')}>
            取消授权
          </Button>
        </div>
      )}
    </div>
  );
}

export function WorkerPlacement({
  task,
  index,
  projectPath,
  workspacePath,
  catalog,
  patch,
}: {
  task: WorkerTask;
  index: number;
  projectPath: string;
  workspacePath: string;
  catalog: WorktreeCatalog;
  patch: (partial: Partial<WorkerTask>) => void;
}) {
  const projects = useProjectPickerItems(catalog);
  const project = task.projectPath || projectPath;
  const path = task.workspacePath || (project === projectPath ? workspacePath : project);
  const board = catalog.data?.boards.find((b) => b.repositoryPath === project);
  const branches = branchOptions(board?.branches ?? []);
  const base = board?.defaultBase || branches[0]?.ref || '';
  const label = '工作者 ' + (index + 1);
  const choices = [
    { id: project, label: '项目目录', detail: project },
    ...(board?.worktrees ?? [])
      .filter((t) => t.path !== project && !t.primary)
      .map((t) => ({ id: t.path, label: t.name || t.branch || shortPath(t.path), detail: t.path, keywords: [t.path, t.branch] })),
  ];
  if (path !== project && !choices.some((row) => row.id === path))
    choices.push({ id: path, label: shortPath(path), detail: path });
  const options = [
    ...choices,
    ...(base
      ? [
          { id: 'child', label: '新建子工作树', icon: <GitFork /> },
          { id: 'new', label: '新建顶层工作树', icon: <GitBranch /> },
        ]
      : []),
  ];
  const pick = (id: string) => {
    const create = id === 'child' || id === 'new';
    patch({
      projectPath: project,
      workspacePath: create ? path : id,
      newWorktree: create,
      childWorktree: id === 'child',
      baseBranch: create ? base : '',
      setupHash: '',
      worktreeName: '',
      allowEdits: false,
      reviewEdits: false, nativeApproval: false,
    });
  };
  return (
    <div className="grid min-w-0 gap-2">
      <div className="grid min-w-0 gap-2 @min-[450px]/workers:grid-cols-2">
        <SearchPicker
          label={label + ' 项目'}
          value={project}
          items={projects}
          placeholder="选择本机项目…"
          empty="没有其他项目"
          change={(id) => {
            if (id !== project)
              patch({
                projectPath: id,
                workspacePath: id,
                newWorktree: false,
                childWorktree: false,
                worktreeName: '',
                baseBranch: '',
                setupHash: '',
                allowEdits: false,
                reviewEdits: false, nativeApproval: false,
              });
          }}
        />
        <SearchPicker
          label={label + ' 工作区'}
          value={task.newWorktree ? (task.childWorktree ? 'child' : 'new') : path}
          items={options}
          placeholder="选择工作树…"
          empty="没有匹配的工作树"
          change={pick}
        />
      </div>
      {task.newWorktree && (
        <div className="border-border grid min-w-0 gap-2 border-l-2 pl-3">
          <SearchPicker
            label={label + ' 基础分支'}
            value={task.baseBranch ?? ''}
            items={branches.map((b) => ({ id: b.ref, label: b.label, icon: <GitBranch /> }))}
            placeholder="搜索基础分支…"
            empty="没有可用分支"
            change={(baseBranch) => patch({ baseBranch, setupHash: '', allowEdits: false, reviewEdits: false, nativeApproval: false })}
          />
          <Input
            aria-label={label + ' 工作树名称'}
            value={task.worktreeName ?? ''}
            placeholder="工作树名称（留空自动生成）"
            onChange={(event) => patch({ worktreeName: event.target.value })}
          />
          <SetupConsent
            project={project}
            base={task.baseBranch ?? ''}
            hash={task.setupHash ?? ''}
            change={(setupHash) => patch({ setupHash })}
          />
          <p className={hint}>{task.childWorktree ? '父工作区 · ' + path + '。' : ''}执行后保留工作树，未授权时跳过初始化。</p>
        </div>
      )}
    </div>
  );
}
