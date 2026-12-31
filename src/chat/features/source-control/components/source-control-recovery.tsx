import { Textarea } from '@/chat/ui/textarea';
import { Checkbox } from '@/chat/ui/checkbox';
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import {
  ChevronDown,
  GitMerge,
  Info,
  Loader2,
  RotateCcw,
  SlidersHorizontal,
  Sparkle,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import { AppService } from '@/mygo';
import { useShell } from '@/chat/store';
import { AGENT_NAMES, selectModel } from '@/chat/data';
import type { AgentId, AgentSelection } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, DropdownMenuItem } from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import {
  appendCommitVariable,
  defaultSaveTarget,
  globalAIKey,
  readCommitSettings,
  readRepositoryAI,
  repositoryAIKey,
  type SaveTarget,
} from '@/chat/features/source-control/lib/commit-recipe';
import {
  conflictPrompt,
  failurePrompt,
  failureSummary,
  readRecoveryRecipe,
  recoveryKey,
  recoveryLabels,
  recoveryTarget,
  renderRecoveryPrompt,
  sameRecoveryRecipe,
  type CommitFailure,
  type RecoveryAction,
  type RecoveryContext,
  type RecoveryRecipe,
} from '@/chat/features/source-control/lib/git-recovery';
import { SourceControlModelPicker } from '../../agents/components/model-picker';
import { SourceControlSelect } from './source-control-select';
import { PromptVariables } from './commit-recipe-fields';

const overlay = 'fixed inset-0 z-[100] bg-black/35';
const dialog =
  'work-dialog fixed top-1/2 left-1/2 z-[101] flex min-h-0 min-w-0 w-[calc(100%-2rem)] max-w-2xl -translate-1/2 flex-col gap-4 overflow-hidden p-4 outline-none';
function Close() {
  return (
    <Dialog.Close
      aria-label="关闭"
      className="focus-visible:ring-ring absolute top-4 right-4 rounded-xs opacity-70 outline-none hover:opacity-100 focus-visible:ring-2"
    >
      <X className="size-4" />
    </Dialog.Close>
  );
}

function useRecovery(action: RecoveryAction, repository: string, disabled: boolean, onStart?: () => void) {
  const { shell, actions } = useShell();
  const [global, setGlobal] = useSidebarPreferences(recoveryKey(action), readRecoveryRecipe);
  const [local, setLocal] = useSidebarPreferences(recoveryKey(action, repository), readRecoveryRecipe);
  const [globalAI] = useSidebarPreferences(globalAIKey, readCommitSettings);
  const [localAI] = useSidebarPreferences(repositoryAIKey(repository), readRepositoryAI);
  const enabled = localAI.enabled ?? globalAI.enabled;
  const current = local.configured ? local : global;
  const { workspace, commitFailure, activeGroupId, defaultAgent, available, catalog } = shell;
  const [editor, setEditor] = useState<{ context: RecoveryContext; recipe: RecoveryRecipe; groupId: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const blocked = disabled || shell.workspaceLocked || shell.catalogBusy || !enabled;
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  const close = () => {
    request.current?.abort();
    request.current = null;
    setChecking(false);
    setEditor(null);
    setError('');
  };
  const preferred = available.includes(defaultAgent) ? defaultAgent : (available[0] ?? defaultAgent);
  function prepare(customize = false) {
    if (blocked || request.current) return;
    if (action === 'fixCommitFailure' && (!commitFailure || commitFailure.indexVersion !== workspace.indexVersion)) {
      actions.notifyToast('Git 状态已变化，请刷新源代码管理后重试');
      return;
    }
    const prompt =
      action === 'fixCommitFailure' && commitFailure ? failurePrompt(workspace.path, commitFailure) : conflictPrompt(workspace);
    if (!prompt) {
      actions.notifyToast('没有可发送的未解决冲突');
      return;
    }
    const context = { path: workspace.path, target: recoveryTarget(workspace, action), action, prompt };
    const agent = current.agent || preferred;
    const valid =
      available.includes(agent) &&
      catalog[agent].length > 0 &&
      (!current.selection || catalog[agent].some((m) => m.value === current.selection?.model));
    const review =
      customize || (action === 'resolveConflicts' && (!current.configured || !current.agent || !valid || !current.prompt.trim()));
    const recipe = { ...current, agent: valid ? agent : preferred, selection: valid ? current.selection : null };
    if (review && action === 'fixCommitFailure') {
      setEditor({ context, recipe, groupId: activeGroupId });
      return;
    }
    if (!review && !valid) {
      actions.notifyToast(available.length ? '已保存的智能体不可用，请使用自定义启动选择其他智能体' : '没有启用智能体');
      return;
    }
    void check(context, activeGroupId, review ? null : recipe);
  }
  async function check(context: RecoveryContext, groupId: string, recipe: RecoveryRecipe | null, saveTo?: SaveTarget) {
    if (blocked || request.current) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setChecking(true);
    setError('');
    try {
      await AppService.checkGitRecovery.with({ signal: ctrl.signal })(context.path, context.target);
      if (ctrl.signal.aborted) return;
      if (!recipe) {
        const valid = current.agent && available.includes(current.agent) && catalog[current.agent].length > 0;
        setEditor({
          context,
          groupId,
          recipe: {
            ...current,
            agent: valid && current.agent ? current.agent : preferred,
            selection: valid ? current.selection : null,
          },
        });
        return;
      }
      const agent = recipe.agent || preferred;
      const selection = selectModel(catalog[agent], recipe.selection ?? undefined);
      const prompt = renderRecoveryPrompt(recipe.prompt, context.prompt);
      if (!prompt) throw Error('请输入提示词模板');
      if (!actions.startGitRecovery(context, groupId, agent, selection, prompt))
        throw Error('工作区或智能体已更改，请重新打开后重试');
      const persisted = saveTo ? (saveTo === 'global' ? setGlobal : setLocal)({ ...recipe, configured: true }) : true;
      setEditor(null);
      onStart?.();
      actions.notifyToast(
        !persisted
          ? '存储不可用，预设仅在本次运行中生效'
          : action === 'resolveConflicts'
            ? '已启动 AI 智能体处理冲突'
            : '已启动 AI 智能体处理提交失败',
      );
    } catch (e) {
      if (ctrl.signal.aborted) return;
      const message = e instanceof Error ? e.message : '无法启动智能体';
      if (editor) setError(message);
      else actions.notifyToast(message);
    } finally {
      if (request.current === ctrl) {
        request.current = null;
        setChecking(false);
      }
    }
  }
  const review = enabled && editor && (
    <RecoveryEditor
      context={editor.context}
      initial={editor.recipe}
      global={global}
      local={local}
      preferred={preferred}
      disabled={blocked}
      checking={checking}
      error={error}
      close={close}
      launch={(recipe, saveTo) => void check(editor.context, editor.groupId, recipe, saveTo)}
    />
  );
  return { enabled, review, prepare, busy: blocked || checking, checking };
}

function RecoveryEditor({
  context,
  initial,
  global,
  local,
  preferred,
  disabled,
  checking,
  error,
  close,
  launch,
}: {
  context: RecoveryContext;
  initial: RecoveryRecipe;
  global: RecoveryRecipe;
  local: RecoveryRecipe;
  preferred: AgentId;
  disabled: boolean;
  checking: boolean;
  error: string;
  close: () => void;
  launch: (value: RecoveryRecipe, saveTo?: SaveTarget) => void;
}) {
  const { shell, actions } = useShell();
  const { action } = context;
  const [agent, selectAgent] = useState<AgentId>(initial.agent || preferred);
  const [selections, setSelections] = useState<Partial<Record<AgentId, AgentSelection>>>(() =>
    initial.selection ? { [agent]: initial.selection } : {},
  );
  const [template, setTemplate] = useState(initial.prompt);
  const [save, setSave] = useState(true);
  const [target, setTarget] = useState<SaveTarget>(defaultSaveTarget);
  const value = {
    agent,
    selection: selectModel(shell.catalog[agent], selections[agent]),
    prompt: template.trim(),
    configured: true,
  };
  const saved = sameRecoveryRecipe(target === 'global' ? global : local, value);
  const ready = shell.available.includes(agent) && !!value.selection.model;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={overlay} />
        <Dialog.Content
          data-recovery-editor=""
          className={cn(dialog, 'max-h-[min(82vh,42rem)]')}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <header className="flex shrink-0 flex-col gap-2 pr-7">
            <Dialog.Title className="text-sm font-semibold">{recoveryLabels[action].dialog}</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">
              {action === 'resolveConflicts'
                ? '启动智能体前请查看并编辑完整的命令输入'
                : '启动前请选择智能体并编辑完整的命令输入'}
            </Dialog.Description>
          </header>
          <div className="scrollbar-sleek max-h-[min(60vh,31rem)] min-h-0 min-w-0 space-y-4 overflow-y-auto pr-1">
            <div className="space-y-2">
              <span className="block text-xs font-medium">智能体</span>
              {shell.available.length ? (
                <SourceControlModelPicker
                  available={shell.available}
                  catalog={shell.catalog}
                  catalogBusy={shell.catalogBusy}
                  catalogWarning={shell.catalogWarning}
                  refreshModels={actions.refreshModels}
                  agent={agent}
                  selections={selections}
                  disabled={checking}
                  onAgentChange={selectAgent}
                  onSelectionChange={(id, next) => setSelections((prev) => ({ ...prev, [id]: next }))}
                />
              ) : (
                <div className="bg-muted/30 text-muted-foreground flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-xs">
                  {shell.catalogBusy ? '正在检测智能体…' : '没有启用智能体'}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      close();
                      actions.openSettings('agents');
                    }}
                  >
                    设置
                  </Button>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <label htmlFor="source-control-agent-command-input" className="text-xs font-medium">
                    提示词模板
                  </label>
                  <p className="text-muted-foreground mt-1 text-[11px] leading-4">自定义启动智能体前发送给它的内容</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={checking || template === initial.prompt}
                  onClick={() => {
                    setTemplate(initial.prompt);
                    actions.notifyToast('已重置提示词模板', () => setTemplate(template));
                  }}
                >
                  <RotateCcw className="size-3.5" />
                  重置
                </Button>
              </div>
              <Textarea
                variant="plain"
                id="source-control-agent-command-input"
                rows={7}
                value={template}
                disabled={checking}
                onChange={(event) => setTemplate(event.target.value)}
                spellCheck={false}
                className="border-border bg-background text-foreground focus-visible:ring-ring box-border min-h-[6.5rem] w-full max-w-full min-w-0 resize-y rounded-md border px-2.5 py-2 font-mono text-xs outline-none focus-visible:ring-1"
              />
              <PromptVariables
                disabled={checking}
                defaultPreview={context.prompt}
                onInsert={(name) => setTemplate(appendCommitVariable(template, name))}
              />
              {!template.includes('{basePrompt}') && (
                <p className="border-destructive/30 bg-destructive/5 text-destructive flex items-start gap-1.5 rounded-md border px-2.5 py-2 text-[11px] leading-4">
                  <TriangleAlert className="mt-px size-3 shrink-0" />
                  {'此模板不包含 {basePrompt}，因此智能体不会收到默认提示词'}
                </p>
              )}
            </div>
            {local.configured && local.agent && local.agent !== (global.agent || preferred) && (
              <div className="bg-muted/30 text-muted-foreground flex items-start gap-1.5 rounded-md border px-2.5 py-2 text-[11px] leading-4">
                <Info className="mt-px size-3 shrink-0" />
                此仓库会覆盖你的全局默认值({AGENT_NAMES[global.agent || preferred]})，当前运行 {AGENT_NAMES[local.agent]}
                ，保存到此仓库以更改这里运行的内容
              </div>
            )}
            {ready && (
              <div
                className={cn(
                  'border-border bg-background space-y-2 rounded-md border p-3',
                  save && 'border-foreground shadow-[inset_0_0_0_1px_var(--foreground)]',
                )}
              >
                <label className="grid cursor-pointer grid-cols-[1rem_1fr] items-start gap-2.5">
                  <Checkbox
                    checked={save}
                    disabled={checking}
                    onCheckedChange={(e) => setSave(e === true)}
                    className="mt-0.5 size-3.5"
                  />
                  <span>
                    <span className="block text-xs font-semibold">
                      {saved ? '启动预设已保存' : '保存此提示，下次不再显示此评审'}
                    </span>
                    <span className="text-muted-foreground mt-0.5 block text-[11px] leading-4">
                      {saved ? '更改智能体、参数或提示词模板以更新已保存的预设' : '稍后可以在源代码管理 AI 设置中更改'}
                    </span>
                  </span>
                </label>
                {save && (
                  <div className="border-border grid grid-cols-[5.5rem_1fr] items-center gap-2 border-t pt-2">
                    <span className="text-muted-foreground text-[11px]">保存范围</span>
                    <SourceControlSelect
                      label="保存范围"
                      value={target}
                      options={{ repo: '仅保存到此存储库', global: '所有仓库' }}
                      onChange={(id) => setTarget(id === 'repo' ? 'repo' : 'global')}
                    />
                  </div>
                )}
              </div>
            )}
            {error && (
              <div
                role="alert"
                className="border-destructive/30 bg-destructive/5 text-destructive rounded-md border px-3 py-2 text-xs"
              >
                {error}
              </div>
            )}
          </div>
          <footer className="flex shrink-0 flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={close}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={checking || disabled || !ready || !template.trim()}
              onClick={() => launch(value, save && !saved ? target : undefined)}
            >
              {checking ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
              {save && !saved ? '保存并启动智能体' : '启动智能体'}
            </Button>
          </footer>
          <Close />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ResolveConflicts({
  repository,
  disabled,
  summary = false,
}: {
  repository: string;
  disabled: boolean;
  summary?: boolean;
}) {
  const { shell, actions } = useShell();
  const recovery = useRecovery('resolveConflicts', repository, disabled);
  const button = recovery.enabled && (
    <Button
      type="button"
      size={summary ? 'sm' : 'xs'}
      disabled={recovery.busy}
      aria-busy={recovery.checking}
      aria-label={summary ? '用AI解决' : '用 AI 解决冲突'}
      className={summary ? 'h-7 w-full text-xs' : ''}
      onClick={() => recovery.prepare()}
    >
      {recovery.checking ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3.5" />}
      {summary ? '用AI解决' : '解决'}
    </Button>
  );
  return (
    <>
      {summary ? (
        <div className="px-3 pb-2">
          <div className="rounded-md border border-amber-500/25 bg-amber-500/5 px-3 py-2">
            <div className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 flex-1">
                <div className="text-foreground text-xs font-medium" aria-live="polite">
                  冲突：{shell.workspace.changes.filter((e) => e.status === 'conflicted').length} 未解决
                </div>
                <div className="text-muted-foreground mt-1 text-[11px]">已解决的文件在离开实时冲突状态后会恢复正常更改</div>
              </div>
            </div>
            <div className="mt-2">
              {button}
              <Button
                variant="outline"
                size="sm"
                className={cn('h-7 w-full text-xs', recovery.enabled && 'mt-1.5')}
                onClick={() => actions.openGitView({ kind: 'changes', conflicts: true })}
              >
                <GitMerge className="size-3.5" />
                评审冲突
              </Button>
            </div>
          </div>
        </div>
      ) : (
        button
      )}
      {recovery.review}
    </>
  );
}

export function CommitFailureNotice({
  repository,
  disabled,
  failure,
}: {
  repository: string;
  disabled: boolean;
  failure: CommitFailure;
}) {
  const [details, showDetails] = useState(false);
  const { summary, hasDetails, kind } = failureSummary(failure.error);
  const recovery = useRecovery('fixCommitFailure', repository, disabled, () => showDetails(false));
  function fix(expanded: boolean) {
    if (!recovery.enabled) return null;
    const size = expanded ? 'sm' : 'xs';
    const variant = expanded ? 'default' : 'secondary';
    const icon = expanded ? 'size-4' : 'size-3';
    return (
      <DropdownMenu>
        <div className="flex shrink-0 items-stretch">
          <Button
            type="button"
            variant={variant}
            size={size}
            className="rounded-r-none"
            disabled={recovery.busy}
            tooltip="启动默认 AI 智能体来修复此提交失败"
            aria-label="使用 AI 修复提交失败"
            onClick={() => recovery.prepare()}
          >
            {recovery.checking ? <Loader2 className={cn(icon, 'animate-spin')} /> : <Sparkle className={icon} />}
            {expanded ? '用 AI 修复' : 'AI 修复'}
          </Button>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={variant}
              size={size}
              className={cn('rounded-l-none border-l', expanded ? 'border-primary-foreground/20' : 'border-border')}
              disabled={recovery.busy}
              tooltip
              aria-label="选择智能体来修复提交失败"
            >
              <ChevronDown className={icon} />
            </Button>
          </DropdownMenuTrigger>
        </div>
        <DropdownMenuContent align="end" className="z-[110] min-w-[210px] p-1">
          <DropdownMenuItem
            onSelect={() => recovery.prepare(true)}
            className="gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium"
          >
            <SlidersHorizontal className="text-muted-foreground size-4" />
            自定义启动...
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <>
      <Dialog.Root open={details && hasDetails} onOpenChange={showDetails}>
        <div
          id="commit-area-error"
          role="alert"
          aria-live="polite"
          className="border-destructive/20 bg-card text-card-foreground mt-2 min-w-0 overflow-hidden rounded-lg border shadow-xs"
        >
          <div className="bg-destructive/70 h-0.5" />
          <div className="grid min-w-0 gap-2 px-2.5 py-2.5">
            <div className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-1.5">
              <span className="bg-destructive/10 text-destructive mt-px inline-flex size-4 shrink-0 items-center justify-center rounded-full">
                <TriangleAlert className="size-3" />
              </span>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="text-foreground text-xs font-semibold">提交被阻止</span>
                {kind && (
                  <span className="bg-destructive/10 text-destructive shrink-0 rounded-full px-1.5 py-px text-[10px] leading-4 font-semibold">
                    {kind}
                  </span>
                )}
              </div>
              <p className="text-muted-foreground col-start-2 mt-0.5 line-clamp-3 min-w-0 font-mono text-[11px] leading-4 wrap-anywhere whitespace-pre-line">
                {summary}
              </p>
            </div>
            <div className="ml-[1.375rem] flex min-w-0 flex-wrap items-center gap-1.5">
              {fix(false)}
              {hasDetails && (
                <Dialog.Trigger asChild>
                  <Button type="button" size="xs" variant="outline">
                    详情
                  </Button>
                </Dialog.Trigger>
              )}
            </div>
          </div>
        </div>
        {hasDetails && (
          <Dialog.Portal>
            <Dialog.Overlay className={overlay} />
            <Dialog.Content className={cn(dialog, 'max-h-[85vh]')} onKeyDown={(e) => e.stopPropagation()}>
              <header className="flex shrink-0 flex-col gap-2 pr-7">
                <Dialog.Title className="font-semibold">提交失败</Dialog.Title>
                <Dialog.Description className="text-muted-foreground line-clamp-2 text-sm wrap-anywhere whitespace-pre-line">
                  {summary}
                </Dialog.Description>
              </header>
              <pre className="border-border bg-muted/40 text-foreground scrollbar-sleek max-h-[60vh] min-h-0 overflow-auto rounded-md border p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                {failure.error}
              </pre>
              <footer className="flex shrink-0 flex-wrap justify-end gap-2">
                {fix(true)}
                <Dialog.Close asChild>
                  <Button type="button" size="sm" variant="outline">
                    关闭
                  </Button>
                </Dialog.Close>
              </footer>
              <Close />
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </Dialog.Root>
      {recovery.review}
    </>
  );
}
