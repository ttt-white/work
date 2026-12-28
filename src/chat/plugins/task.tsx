import { useEffect, useRef, useState } from 'react';
import { CalendarClock, ChevronRight, LoaderCircle, MessagesSquare, ShieldCheck, Workflow, X } from 'lucide-react';
import { PluginService, type AutomationConfig, type PluginRef, type PluginSnapshot } from '@/mygo';
import { AgentLaunchPicker, type LaunchOptions } from '../components/automations/agent-picker';
import { AGENT_ORDER, selectModel } from '../data';
import { workerAgents } from '../lib/orchestration';
import { initialAutomation } from '../lib/automations';
import type { WorktreeCatalog } from '../lib/use-worktree-catalog';
import { useShell } from '../store';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { SelectField } from '../ui/select';
import { Textarea } from '../ui/textarea';
import { pluginError, refreshPlugins, type TaskIntent } from './client';
import { activePlugins, featureEnabled, hasGrant, permissions, pluginRef } from './model';
import { useApproval } from './review';
type ScheduleEditor = typeof import('../components/automations/editor').default;

function sameProject(scope: PluginRef, snapshot: PluginSnapshot) {
  return snapshot.project === scope.project && snapshot.epoch === scope.epoch && snapshot.identity === scope.identity;
}
export default function PluginTask({
  intent,
  snapshot,
  catalog,
  close,
}: {
  intent: TaskIntent;
  snapshot: PluginSnapshot;
  catalog: WorktreeCatalog;
  close: () => void;
}) {
  const { shell, actions } = useShell();
  const { manifest, task, text, message, groupId, destination } = intent;
  const [scope, setScope] = useState(() => intent.scope ?? pluginRef(snapshot, manifest));
  const install = activePlugins(snapshot).find(
    (i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash,
  );
  const [prompt, edit] = useState<string | null>(null);
  const [choice, pick] = useState<LaunchOptions>();
  const [error, fail] = useState('');
  const [busy, block] = useState(false);
  const [switching, switchTo] = useState('');
  const [editor, showEditor] = useState<{ Component: ScheduleEditor; config: AutomationConfig }>();
  const [launched, markLaunched] = useState(false);
  const pending = useRef(false);
  const { approve, dialog } = useApproval();
  const taskDisabled = !!install && !featureEnabled(install, 'chat', task.id);
  const invalid =
    !install ||
    taskDisabled ||
    !sameProject(scope, snapshot) ||
    scope.project !== shell.workspace.path ||
    (!!destination && !!manifest.main && !install.running) ||
    (!!intent.scope && prompt === null && !!manifest.main && !install.running);
  const stale = !switching && invalid;
  const need =
    prompt === null && install
      ? manifest.capabilities.filter(
          (cap) =>
            ((message && cap === 'chat:read') ||
              (cap === 'workspace:read' && /\{\{(?:branch|workspace)\}\}/.test(task.template))) &&
            !hasGrant(install, scope, cap),
        )
      : [];
  const ready = !invalid && need.length === 0 && prompt === null && intent.project === scope.project;
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void PluginService.draft
      .with({ signal: controller.signal })(scope, task.id, text, message)
      .then((value) => {
        if (!controller.signal.aborted) edit(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(pluginError(e));
      });
    return () => controller.abort();
  }, [ready, scope, task.id, text, message]);
  const agentChoices = AGENT_ORDER.filter(
    (a) =>
      shell.available.includes(a) && shell.catalog[a].length > 0 && (destination !== 'orchestration' || workerAgents.includes(a)),
  );
  const agent =
    agentChoices.find((a) => a === choice?.agent) ?? agentChoices.find((a) => a === shell.defaultAgent) ?? agentChoices[0];
  const selection = agent
    ? selectModel(
        shell.catalog[agent],
        choice?.agent === agent ? { model: choice.model, effort: choice.effort || 'default', fastMode: choice.fast } : undefined,
      )
    : null;
  const options: LaunchOptions = {
    agent: agent ?? '',
    model: selection?.model ?? '',
    effort: selection?.effort === 'default' ? '' : (selection?.effort ?? ''),
    fast: !!selection?.fastMode,
    surface: 'chat',
    allowEdits: false,
    extraAgentArgs: '',
  };
  const canSave = manifest.capabilities.includes('automation:write');
  const canRun = manifest.capabilities.includes('agent:launch');
  const draftDisabled = invalid || !prompt?.trim() || !scope.identity || busy || shell.workspaceBusy;
  const disabled = draftDisabled || !options.model || shell.catalogBusy;
  const draftOnly = destination === 'workbench' || destination === 'orchestration';
  const title = destination
    ? { workbench: '在工作台新建草稿', orchestration: '交给编排', automation: '创建自动化' }[destination]
    : task.title;
  const workspace = shell.workspace;
  const targets = new Map(
    workspace.recent.map((row) => [
      row.path,
      { value: row.path, label: [row.name, row.branch].filter(Boolean).join(' · '), description: row.path },
    ]),
  );
  for (const tree of catalog.allCards) {
    const value = tree.registeredPath ?? tree.path;
    targets.set(value, { value, label: tree.repository.name + ' · ' + (tree.branch || tree.name), description: value });
  }
  if (workspace.path && !targets.has(workspace.path))
    targets.set(workspace.path, { value: workspace.path, label: workspace.path, description: workspace.branch });
  async function run(fn: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    block(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      fail(pluginError(e));
    } finally {
      pending.current = false;
      block(false);
    }
  }
  function changeWorkspace(path: string) {
    if (path === scope.project || invalid) return;
    void run(async () => {
      switchTo(path);
      try {
        const card = catalog.allCards.find((c) => !c.registeredPath && c.path === path);
        if (!(await (card ? actions.openWorktree(card.repository.path, card.id) : actions.openProject(path))))
          throw new Error('工作区切换失败');
        const latest = await refreshPlugins();
        if (!latest?.identity || latest.project !== path) throw new Error('工作区已更改，请重新打开任务');
        // Only the user-edited draft crosses the boundary. Never re-read the
        // original message or carry a grant or approval into another project.
        setScope(pluginRef(latest, manifest));
      } finally {
        switchTo('');
      }
    });
  }
  function automation(prompt: string, launch: LaunchOptions) {
    const project = catalog.byPath.get(scope.project)?.repository.path ?? scope.project;
    return {
      ...initialAutomation(project, scope.project, launch.agent),
      ...((destination || intent.scope) && { enabled: false }),
      ...launch,
      name: Array.from(prompt.split('\n').find((s) => s.trim()) || task.title)
        .slice(0, 60)
        .join(''),
      prompt: prompt.trim(),
    };
  }
  const [submitted, setSubmitted] = useState<AutomationConfig>();
  function launch() {
    if (disabled || !prompt) return;
    void run(async () => {
      const { agent, model, effort, fast } = options;
      const request = await approve(manifest, scope, {
        kind: 'agent',
        command: task.id,
        prompt,
        agent,
        model,
        effort,
        fast,
        branch: workspace.branch,
      });
      if (!request) return;
      try {
        actions.launchPluginTask(request, groupId, scope.project);
      } catch (e) {
        void PluginService.cancel(request.id).catch(() => {});
        throw e;
      }
      if (!canSave) {
        close();
        return;
      }
      setSubmitted(automation(request.operation.prompt!, options));
      markLaunched(true);
    });
  }
  function openSchedule(config: AutomationConfig) {
    void run(async () => {
      // Keep the reviewed text and current dialog in place until the editor is ready.
      try {
        const { default: Component } = await import('../components/automations/editor');
        showEditor({ Component, config });
      } catch {
        const message = '无法打开自动化编辑器，请重试';
        if (launched) actions.notifyToast(message);
        else fail(message);
      }
    });
  }
  if (editor && !stale)
    return (
      <>
        <editor.Component
          catalog={catalog}
          draft={{
            initialConfig: editor.config,
            reviewSave: async (config) => {
              const request = await approve(manifest, scope, { kind: 'automation', command: task.id, automation: config });
              return request ? PluginService.saveTask(request.id) : null;
            },
          }}
          close={() => showEditor(undefined)}
          saved={(saved) => {
            close();
            actions.openAutomations(saved.id);
            actions.notifyToast(saved.config.enabled ? '自动化已保存并启用' : '已保存暂停的自动化');
          }}
        />
        {dialog}
      </>
    );
  if (launched && submitted && !stale)
    return (
      <div
        role="status"
        className="bg-popover text-popover-foreground fixed right-4 bottom-10 z-40 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-xl border p-3 text-sm shadow-lg"
      >
        <span>已在新聊天提交任务</span>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => openSchedule(submitted)}>
          {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <CalendarClock />}保存为自动化
        </Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label="关闭任务提示" onClick={close}>
          <X />
        </Button>
      </div>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        data-plugin-task=""
        className="plugin-security-chrome max-w-[640px] gap-3 p-4 sm:gap-4 sm:p-6"
        showClose={!busy}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 text-base font-semibold">{title}</DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs wrap-anywhere">
            {title !== manifest.name && manifest.name + ' · '}
            {manifest.key} ·{' '}
            {destination
              ? '请核对内容和个人信息。此步骤不会发送消息或执行任务。'
              : message
                ? '仅处理选定的消息内容'
                : '原聊天草稿与附件将保留'}
          </DialogDescription>
        </DialogHeader>
        {stale && taskDisabled && sameProject(scope, snapshot) && scope.project === shell.workspace.path ? (
          <>
            <p role="alert" className="text-muted-foreground text-sm">
              此任务已关闭。可在插件详情中重新启用。{prompt && '关闭窗口前可复制草稿。'}
            </p>
            {prompt && <Textarea aria-label="任务草稿" value={prompt} readOnly rows={7} className="max-h-[42dvh] resize-y" />}
          </>
        ) : stale ? (
          <p role="alert" className="text-destructive text-sm">
            插件或工作区已变更，请重新发起操作。
          </p>
        ) : need.length ? (
          <>
            <div className="bg-muted space-y-2 rounded-lg p-4 text-sm">
              <p className="flex items-center gap-2 font-medium">
                <ShieldCheck className="size-4" />
                允许插件在此项目中读取以下内容？
              </p>
              <p className="text-muted-foreground text-xs break-all">{scope.project || '请先打开本机项目'}</p>
              {need.map((cap) => (
                <p key={cap}>{permissions[cap]}</p>
              ))}
            </div>
            <p className="text-muted-foreground text-xs">只在你调用插件时读取。可在插件详情中撤销项目授权。</p>
          </>
        ) : prompt === null ? (
          !error && (
            <div className="flex items-center gap-2 text-sm" role="status">
              <LoaderCircle className="size-4 motion-safe:animate-spin" />
              正在生成任务草稿…
            </div>
          )
        ) : (
          <>
            <label className="space-y-2 text-xs font-medium">
              任务草稿
              <Textarea
                autoFocus
                aria-label="任务草稿"
                value={prompt}
                rows={7}
                disabled={busy}
                className="mt-2 max-h-[clamp(5rem,calc(100dvh-19rem),42dvh)] min-h-20 resize-y text-sm font-normal"
                onChange={(e) => edit(e.target.value)}
              />
            </label>
            <div className="grid min-w-0 gap-3 min-[460px]:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <div className="text-muted-foreground text-xs">智能体与模型</div>
                <AgentLaunchPicker
                  chatOnly
                  handoff
                  hidePermissions
                  allowedAgents={agentChoices}
                  c={options}
                  update={(patch) => pick({ ...options, ...patch })}
                  disabled={busy || !agent}
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <div className="text-muted-foreground text-xs">目标工作区</div>
                <SelectField
                  label="目标工作区"
                  value={switching || scope.project}
                  options={[...targets.values()]}
                  placeholder="选择本机项目"
                  disabled={busy || shell.workspaceBusy || !targets.size}
                  change={changeWorkspace}
                />
              </div>
            </div>
            {!agent ? (
              <p className="text-muted-foreground text-xs">
                没有可用的智能体模型。
                <Button variant="ghost" size="xs" onClick={() => void actions.refreshModels()} disabled={shell.catalogBusy}>
                  刷新模型
                </Button>
              </p>
            ) : (
              <p className="text-muted-foreground text-xs wrap-anywhere">
                {scope.project || '请先打开本机项目'} ·{' '}
                {destination === 'automation'
                  ? '默认暂停，可在编辑器中更改'
                  : draftOnly
                    ? '仅打开草稿'
                    : agent === 'pi'
                      ? 'Pi 具有完全访问权限'
                      : '请求批准'}
                {intent.project !== scope.project && ' · 已切换工作区，草稿来自原项目'}
              </p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive text-xs wrap-anywhere">
            {error}
          </p>
        )}
        <DialogFooter className="flex-wrap">
          <Button variant="outline" disabled={busy} onClick={close}>
            {stale ? '关闭' : '取消'}
          </Button>
          {!stale &&
            (need.length ? (
              <Button
                disabled={busy || !scope.identity}
                onClick={() =>
                  void run(async () => {
                    for (const cap of need) await PluginService.grant(scope, cap, scope.project, true);
                    await refreshPlugins();
                  })
                }
              >
                允许当前项目
              </Button>
            ) : (
              prompt !== null && (
                <>
                  {draftOnly && canRun && (
                    <Button
                      disabled={draftDisabled}
                      onClick={() => {
                        try {
                          actions.openPluginDraft(scope, destination, prompt, agent, selection);
                          close();
                        } catch (e) {
                          fail(pluginError(e));
                        }
                      }}
                    >
                      {destination === 'workbench' ? <MessagesSquare /> : <Workflow />}
                      {destination === 'workbench' ? '打开工作台草稿' : '打开编排编辑器'}
                    </Button>
                  )}
                  {canSave && !draftOnly && (
                    <Button
                      variant={destination ? 'default' : 'secondary'}
                      disabled={disabled}
                      onClick={() => openSchedule(automation(prompt, options))}
                    >
                      <CalendarClock />
                      {destination ? '设置自动化' : '保存为自动化'}
                    </Button>
                  )}
                  {canRun && !destination && (
                    <Button disabled={disabled} onClick={launch}>
                      审阅任务
                      <ChevronRight />
                    </Button>
                  )}
                </>
              )
            ))}
        </DialogFooter>
        {dialog}
      </DialogContent>
    </Dialog>
  );
}
