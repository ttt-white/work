import { useCallback, useState } from 'react';
import { GitPullRequest, RefreshCw } from 'lucide-react';
import { AppService, type GitHubProject } from '@/mygo';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { githubSettingsId, repositoryName } from '@/chat/features/github/lib/github-pulls';
import { useGitHub } from '@/chat/features/github/lib/use-github';
import { useGitHubBar, useGitHubPrompt } from '@/chat/features/source-control/lib/use-source-control-settings';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { SelectField } from '@/chat/ui/select';
import { GitHubLoginCommand, GitHubSyncButton } from './github-pulls';
import { SettingsCard, SettingsRow, SettingsToggle } from '../../settings/components/settings-layout';

export function GitHubPromptSetting() {
  const [{ visible }, set] = useGitHubPrompt();
  return (
    <SettingsRow
      title="未关联时显示「连接 GitHub」"
      description="仅在未关联的项目中显示连接提示。已关联项目的 PR 入口默认隐藏，可在项目设置中开启。"
      control={
        <SettingsToggle label="未关联时显示「连接 GitHub」" checked={visible} onChange={(show) => set({ visible: show })} />
      }
    />
  );
}

export function GitHubSettings({ path }: { path: string }) {
  const github = useGitHub();
  const project = github.projects.get(path);
  const bar = useGitHubBar(path, !!project);
  if (!github.enabled) return null;
  return (
    <SettingsCard id={githubSettingsId} title="GitHub 拉取请求" action={project && <GitHubSyncButton project={project} />}>
      <SettingsRow
        title="源代码管理中的 GitHub 入口"
        description={project ? '隐藏入口会保留此项目的 PR 同步和通知。' : '应用于此项目的所有工作树，无需关联仓库。'}
        control={
          <SelectField
            size="sm"
            label="源代码管理中的 GitHub 入口"
            value={bar.mode}
            options={{ inherit: bar.inherited ? '默认（显示）' : '默认（隐藏）', show: '显示', hide: '隐藏' }}
            change={(mode) => bar.set({ mode })}
          />
        }
      />
      <RepositoryForm key={JSON.stringify([path, project?.repository])} path={path} project={project} />
    </SettingsCard>
  );
}

function RepositoryForm({ path, project }: { path: string; project: GitHubProject | undefined }) {
  const github = useGitHub();
  const [revision, detect] = useState(0);
  const [choice, choose] = useState<string>();
  const [input, edit] = useState('');
  const [editing, setEditing] = useState(!project);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const read = useCallback((signal: AbortSignal) => AppService.gitHubRemotes.with({ signal })(path), [path]);
  const remotes = useScopedRead(editing, read, revision, path);
  const options = (remotes.value ?? []).map(({ name, repository }) => ({
    value: name,
    label: name + ' · ' + repositoryName(repository),
  }));
  const selected =
    choice ?? remotes.value?.find((remote) => remote.repository === project?.repository)?.name ?? options[0]?.value ?? '';
  const repository = selected ? remotes.value?.find((remote) => remote.name === selected)?.repository : input.trim();
  const updated = project?.syncedAt
    ? new Date(project.syncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';
  async function save(repo: string, notifications = project?.notifications ?? false) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      await AppService.setGitHubProject(path, project?.repository ?? '', repo, notifications);
      if (project && repo) setEditing(false);
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      github.reload();
    }
  }
  return (
    <>
      {project && (
        <SettingsRow
          title={repositoryName(project.repository)}
          icon={<GitPullRequest className="size-4" />}
          description={[
            project.viewer ? '@' + project.viewer : updated ? '公开访问' : '',
            project.syncing ? '正在同步…' : updated ? '上次同步 ' + updated : '尚未同步',
          ]
            .filter(Boolean)
            .join(' · ')}
          control={
            <Button variant="outline" size="sm" onClick={() => github.open(path)}>
              查看 PR{project.pulls.length ? ' (' + project.pulls.length + ')' : ''}
            </Button>
          }
        />
      )}
      {project?.problem && (
        <div role="alert" className="text-destructive px-5 py-3 text-xs leading-relaxed">
          {project.problem}
          {project.nextSync > 0
            ? '。下次同步 ' + new Date(project.nextSync).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
            : null}
        </div>
      )}
      {editing && (
        <form
          className="flex flex-col gap-2.5 px-5 py-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (repository) void save(repository);
          }}
        >
          <div className="flex items-center gap-1 text-[13px] font-medium">
            关联仓库
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label="重新检测 Git 远端"
              tooltip
              disabled={remotes.loading || busy}
              onClick={() => {
                choose(undefined);
                detect((n) => n + 1);
              }}
            >
              <RefreshCw className={remotes.loading ? 'animate-spin' : ''} />
            </Button>
          </div>
          {options.length > 0 && (
            <SelectField
              size="sm"
              label="GitHub 仓库来源"
              options={[...options, { value: '', label: '手动填写仓库' }]}
              value={selected}
              change={(value) => {
                choose(value);
                setProblem('');
              }}
              disabled={busy}
            />
          )}
          {!selected && (
            <Input
              aria-label="GitHub 仓库地址"
              aria-invalid={!!problem}
              value={input}
              disabled={busy}
              autoComplete="off"
              maxLength={512}
              spellCheck={false}
              placeholder="owner/repo 或 https://github.com/owner/repo"
              onChange={(e) => {
                edit(e.target.value);
                choose('');
                setProblem('');
              }}
            />
          )}
          {remotes.error && (
            <p className="text-destructive text-xs" role="alert">
              {remotes.error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p className="text-muted-foreground min-w-40 flex-1 text-xs leading-relaxed">
              定期同步最近更新的 50 个 PR 和最近活跃的 50 个未关闭 PR。新动态会显示在「活动」里。
            </p>
            {project && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setProblem('');
                }}
              >
                取消
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!repository || busy || repository === project?.repository}>
              {project ? '保存关联' : '连接 GitHub'}
            </Button>
          </div>
        </form>
      )}
      {(problem || github.error) && (
        <p role="alert" className="text-destructive px-5 py-3 text-xs">
          {problem || github.error}
        </p>
      )}
      {(!project?.viewer || project.problem) && (
        <div className="flex flex-col gap-2 px-5 py-3.5">
          <p className="text-muted-foreground text-xs leading-relaxed">
            公开仓库可免登录查看。合并 PR、访问私有仓库或查看审查和 CI 状态，请在本机终端登录 GitHub CLI 后刷新。
          </p>
          <GitHubLoginCommand repository={project?.repository} />
        </div>
      )}
      {project && (
        <SettingsRow
          title="桌面通知"
          description="Work 在后台运行时，收到 PR 更新后提醒。通知只显示项目名和更新数量。"
          control={
            <SettingsToggle
              label="GitHub PR 桌面通知"
              checked={project.notifications}
              disabled={busy || editing}
              onChange={(value) => void save(project.repository, value)}
            />
          }
        />
      )}
      {project?.notificationProblem && (
        <p role="alert" className="text-status-warning-text px-5 py-3 text-xs">
          {project.notificationProblem}
        </p>
      )}
      {project && !editing && (
        <div className="flex justify-end gap-2 px-5 py-3">
          <Button variant="ghost-muted" size="sm" disabled={busy} onClick={() => setEditing(true)}>
            更换仓库
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void save('', false)}>
            断开关联
          </Button>
        </div>
      )}
    </>
  );
}
