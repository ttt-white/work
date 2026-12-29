import { usePlugins, type ActionIntent, type BuildIntent } from '@/chat/plugins/client';
import { authorized, initialPipeline, readPlan } from '@/chat/lib/automation-build';
import { automationActions, type ActionGrant } from '@/chat/lib/automation-actions';
import { WorkflowSnapshot } from './workflow-snapshot';
import { Textarea } from '@/chat/ui/textarea';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogFooter } from '@/chat/ui/dialog';
import { Pencil, Sparkles, X } from 'lucide-react';
import { initialAutomation, pickerRule, rulePicker, type AutomationTemplate } from '@/chat/lib/automations';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { AppService, type Automation, type AutomationConfig } from '@/mygo';
import { EditorSettings } from './editor-settings';
import { PluginActionPicker } from './plugin-action-picker';
import { DraftDecision } from './dialogs';
import { useSchedulePreview } from './schedule';
import { message, TemplateCards } from './shared';

const Prompt = lazy(() => import('./prompt'));
export type EditorDraft = {
  task?: Automation;
  build?: BuildIntent;
  pipeline?: boolean;
  actionIntent?: ActionIntent;
  pluginTask?: boolean;
  template?: AutomationTemplate;
  initialConfig?: AutomationConfig;
  reviewSave?: (config: AutomationConfig) => Promise<Automation | null>;
};
export default function AutomationEditor({
  draft: { task, template, initialConfig, reviewSave, build, pipeline, actionIntent, pluginTask },
  catalog,
  close,
  saved,
}: {
  draft: EditorDraft;
  catalog: WorktreeCatalog;
  close: () => void;
  saved: (task: Automation) => void;
}) {
  const { shell } = useShell();
  const { snapshot } = usePlugins();
  const choices = automationActions(snapshot);
  const [grant, authorize] = useState<ActionGrant>();
  const [initial] = useState(() => {
    const current = shell.workspace.path || shell.workspace.recent[0]?.path || '';
    const project = catalog.byPath.get(current)?.repository.path || current;
    if (actionIntent || pluginTask) {
      const first = choices.find((c) => c.handler === 'worker.run' && !c.disabled);
      const path = actionIntent?.scope.project ?? project;
      return {
        ...initialAutomation(path, path, 'plugin'),
        surface: 'plugin',
        missedRunGraceMinutes: 0,
        pluginAction: actionIntent ? actionIntent.manifest.key + '/' + actionIntent.item.id : (first?.value ?? ''),
        pluginHash: actionIntent?.manifest.hash ?? first?.hash ?? '',
        name: actionIntent?.item.title ?? '',
      };
    }
    if (build)
      return initialPipeline(
        build.scope.project,
        build.manifest.key + '/' + build.item.id,
        build.manifest.hash,
        build.source.draft.target.key + (build.source.mode === 'build' ? ' 定时构建' : ' 定时巡检'),
      );
    if (pipeline) {
      const first = choices.find((c) => c.handler === 'build.pipeline' && !c.disabled);
      return initialPipeline(project, first?.value ?? '', first?.hash ?? '', '');
    }
    const agent = shell.available.includes(shell.defaultAgent) ? shell.defaultAgent : shell.available[0] || shell.defaultAgent;
    return task?.config ?? initialConfig ?? initialAutomation(project, current, agent, template);
  });
  const [config, setConfig] = useState(initial),
    [picker, setPicker] = useState(() => rulePicker(initial.rule));
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(''),
    [picking, pick] = useState(false),
    [attempted, setAttempted] = useState(false),
    [decision, decide] = useState<{ action: 'discard' | AutomationTemplate; trigger: HTMLElement | null } | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const templateButton = useRef<HTMLButtonElement>(null);
  const prompt = useRef<{ focus: () => void }>(null);
  const afterClose = useRef<(() => void) | null>(null);
  const title = useRef<HTMLTextAreaElement>(null),
    content = useRef<HTMLDivElement>(null),
    pending = useRef(false);
  const rule = pickerRule(picker);
  // Keep both choices in the editor, but only compare and submit the active workspace mode.
  const draft =
    config.workspaceMode === 'existing'
      ? { ...config, rule, baseBranch: '', setupHash: '' }
      : { ...config, rule, workspacePath: '' };
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const preview = useSchedulePreview(picker, config);
  const standalone = config.surface === 'build' || config.surface === 'plugin';
  const selected = choices.find((c) => c.value === config.pluginAction && c.hash === config.pluginHash && !c.disabled);
  const generic = config.surface === 'plugin' || !!config.pluginPlan || selected?.handler === 'worker.run';
  const requiresReview = generic || standalone || !!config.buildPlan || selected?.handler === 'build.pipeline';
  const validReview = generic
    ? selected?.handler === 'worker.run' && !!config.pluginPlan && !!grant?.confirmed && !!grant.token
    : selected?.handler === 'build.pipeline' && authorized(readPlan(config.buildPlan), grant);
  const canSave = !saving && !!config.projectPath && (!task || dirty) && (!requiresReview || validReview);
  const invalidName = !config.name.trim() || Array.from(config.name.trim()).length > 160;
  const invalidPrompt = !standalone && !config.prompt.trim();
  const missingWorkspace = config.workspaceMode === 'existing' ? !config.workspacePath : !config.baseBranch;
  const update = (patch: Partial<AutomationConfig>) => {
    setError('');
    setConfig((c) => ({ ...c, ...patch }));
  };
  const leave = (after?: () => void) => {
    if (pending.current || decision) return;
    if (dirty) {
      afterClose.current = after ?? null;
      decide({ action: 'discard', trigger: lastFocus.current });
    } else {
      close();
      after?.();
    }
  };
  const requestClose = () => leave();
  const apply = (t: AutomationTemplate) => {
    setAttempted(false);
    update({ name: t.name, prompt: t.prompt, missedRunGraceMinutes: t.grace });
    setPicker(t.schedule);
  };
  const save = async () => {
    if (!canSave || pending.current || decision || picking) return;
    setAttempted(true);
    if (invalidName || invalidPrompt || missingWorkspace || !rule || preview.error) {
      requestAnimationFrame(() => {
        const field = content.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
        field?.scrollIntoView({ block: 'center' });
        if (!invalidName && invalidPrompt) prompt.current?.focus();
        else field?.focus({ preventScroll: true });
      });
      return;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const result =
        generic && grant
          ? await AppService.savePluginAutomation(
              task?.id ?? '',
              task?.revision ?? 0,
              draft,
              grant.token,
              grant.confirmed,
              grant.extraConfirmed,
            )
          : requiresReview && grant
            ? await AppService.saveBuildAutomation(
                task?.id ?? '',
                task?.revision ?? 0,
                draft,
                grant.token,
                grant.confirmed,
                grant.extraConfirmed,
              )
            : reviewSave
              ? await reviewSave(draft)
              : await AppService.saveAutomation(task?.id ?? '', task?.revision ?? 0, draft);
      if (result) saved(result);
      else {
        setSaving(false);
        pending.current = false;
      }
    } catch (cause) {
      setError(message(cause));
      setSaving(false);
      pending.current = false;
    }
  };
  useLayoutEffect(() => {
    const el = title.current;
    if (!el) return;
    const resize = () => {
      el.style.height = 'auto';
      el.style.height = Math.min(115, el.scrollHeight) + 'px';
    };
    resize();
    const observer = new ResizeObserver(resize);
    if (el.parentElement) observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [config.name]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        showClose={false}
        ref={content}
        aria-describedby={undefined}
        className="@container h-[min(880px,90vh)] max-w-[1080px] gap-0 overflow-hidden p-0"
        onFocusCapture={(e) => {
          if (e.currentTarget.contains(e.target)) lastFocus.current = e.target;
        }}
        onInteractOutside={(e) => {
          if (saving || picking || decision) e.preventDefault();
        }}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229 || picking || decision || saving) {
            event.preventDefault();
            return;
          }
          const find = content.current?.querySelector<HTMLElement>('.find-widget.visible');
          if (find) {
            event.preventDefault();
            if (!(event.target instanceof Element && event.target.closest('.monaco-editor')))
              find.querySelector<HTMLElement>('.button.close')?.click();
          }
        }}
        onKeyDownCapture={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            void save();
          }
        }}
      >
        <header className="border-border/50 relative flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b py-2 pr-12 pl-4 text-[13px] font-medium">
          <DialogTitle className="min-w-0 text-sm leading-snug font-semibold">{task ? '编辑自动化' : '创建自动化'}</DialogTitle>
          {!task && !standalone && (
            <Popover open={picking && !saving} onOpenChange={pick}>
              <PopoverTrigger asChild>
                <Button
                  ref={templateButton}
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  className="h-auto min-h-8 whitespace-normal"
                >
                  <Sparkles />
                  使用模板
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="scrollbar-sleek grid max-h-[calc(var(--radix-popover-content-available-height)-2px)] w-96 max-w-[calc(100vw-2rem)] gap-2 overflow-y-auto p-3"
              >
                <TemplateCards
                  choose={(t) => {
                    pick(false);
                    if (dirty || config.prompt.trim() || config.name.trim())
                      decide({ action: t, trigger: templateButton.current });
                    else apply(t);
                  }}
                />
              </PopoverContent>
            </Popover>
          )}
          <Button
            variant="plain"
            className="text-muted-foreground hover:bg-accent hover:text-foreground absolute top-1/2 right-3 grid size-6 -translate-y-1/2 place-items-center rounded-md"
            disabled={saving}
            tooltip
            aria-label="关闭编辑器"
            onClick={requestClose}
          >
            <X className="size-4" />
          </Button>
        </header>
        <div
          inert={saving}
          className="scrollbar-sleek flex min-h-0 flex-1 flex-col @max-[35rem]:overflow-y-auto @min-[35rem]:flex-row"
        >
          <section
            className={
              'scrollbar-sleek flex min-h-0 min-w-0 flex-1 flex-col px-6 py-4 @max-[35rem]:flex-none @max-[35rem]:px-4 ' +
              (requiresReview ? 'overflow-auto @max-[35rem]:overflow-visible' : 'overflow-hidden')
            }
          >
            <div className="group/title mb-4 flex max-w-full min-w-0 items-start gap-1">
              <Textarea
                ref={title}
                variant="plain"
                aria-invalid={attempted && invalidName}
                aria-describedby={attempted && invalidName ? 'automation-name-error' : undefined}
                aria-label="自动化名称"
                className="placeholder:text-muted-foreground aria-invalid:text-destructive [field-sizing:content] max-h-[115px] max-w-[calc(100%-2rem)] min-w-0 resize-none overflow-hidden border-0 bg-transparent p-0 text-xl leading-tight font-semibold shadow-none outline-none"
                value={config.name}
                rows={1}
                placeholder="工作日仓库审计"
                onChange={(e) => update({ name: e.target.value.replace(/[\r\n]+/g, ' ') })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    prompt.current?.focus();
                  }
                }}
              />
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="编辑名称"
                onClick={() => title.current?.focus()}
                className="text-muted-foreground mt-1 transition-opacity group-focus-within/title:opacity-100 group-hover/title:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
              >
                <Pencil className="size-4" />
              </Button>
            </div>
            {attempted && invalidName && (
              <p id="automation-name-error" role="alert" className="text-destructive -mt-3 mb-3 text-xs">
                请输入 1 到 160 个字符的自动化名称
              </p>
            )}
            {!standalone && (
              <>
                <div className="text-muted-foreground mb-2 text-xs font-medium">提示词</div>
                <div
                  data-slot="automation-prompt-editor"
                  style={requiresReview ? { minHeight: '12rem' } : undefined}
                  aria-invalid={attempted && invalidPrompt}
                  aria-describedby={attempted && invalidPrompt ? 'automation-prompt-error' : undefined}
                  className="border-border/70 focus-within:border-ring focus-within:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 relative min-h-0 w-full flex-1 overflow-hidden rounded-lg border [--vscode-editor-placeholder-foreground:color-mix(in_srgb,var(--muted-foreground)_50%,transparent)] focus-within:ring-[3px] @max-[35rem]:min-h-[max(12rem,40vh)]"
                >
                  <Suspense fallback={<div aria-hidden className="bg-background size-full" />}>
                    <Prompt ref={prompt} value={config.prompt} change={(prompt) => update({ prompt })} />
                  </Suspense>
                </div>
                <WorkflowSnapshot raw={config.workflow} />
                {attempted && invalidPrompt && (
                  <p role="alert" id="automation-prompt-error" className="text-destructive mt-1 text-xs">
                    请输入自动化要执行的任务。
                  </p>
                )}
                <p className="text-muted-foreground mt-2 text-xs">
                  支持技能、文件路径和内置命令，例如 <code className="bg-muted rounded px-1 font-mono text-[11px]">/goal</code>。
                </p>
              </>
            )}
            {!reviewSave && !config.workflow && (
              <PluginActionPicker
                config={config}
                update={update}
                source={
                  build &&
                  config.pluginAction === build.manifest.key + '/' + build.item.id &&
                  config.pluginHash === build.manifest.hash
                    ? build.source
                    : undefined
                }
                intent={actionIntent}
                grant={grant}
                authorize={authorize}
              />
            )}
          </section>
          <EditorSettings
            requiresReview={requiresReview}
            leave={leave}
            preview={preview}
            workspaceInvalid={attempted && missingWorkspace}
            c={config}
            update={update}
            picker={picker}
            setPicker={(p) => {
              setError('');
              setPicker(p);
            }}
            catalog={catalog}
          />
        </div>
        {error && (
          <p role="alert" className="text-destructive mx-5 my-2 max-h-24 overflow-auto text-xs wrap-anywhere">
            {error}
          </p>
        )}
        <DialogFooter className="border-border/50 flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3">
          <p className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs @max-sm:hidden">
            <Sparkles className="size-3.5 shrink-0" />
            <span className="truncate">
              {config.enabled ? '保存后，将自动运行，直到暂停。' : '保存后保持暂停，可随时手动运行。'}
            </span>
          </p>
          <div className="ml-auto flex shrink-0 gap-2">
            <Button variant="outline" disabled={saving} onClick={requestClose}>
              取消
            </Button>
            <Button disabled={!canSave} onClick={() => void save()}>
              {saving
                ? reviewSave
                  ? '等待确认…'
                  : '保存中…'
                : reviewSave
                  ? '审阅执行计划'
                  : requiresReview
                    ? '授权并保存'
                    : task
                      ? '保存更改'
                      : '创建'}
            </Button>
          </div>
        </DialogFooter>
        {decision && (
          <DraftDecision
            decision={decision.action}
            name={config.name}
            trigger={decision.trigger}
            cancel={() => decide(null)}
            confirm={() => {
              if (decision.action === 'discard') {
                close();
                afterClose.current?.();
                return;
              }
              apply(decision.action);
              decide(null);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
