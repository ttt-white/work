import { Textarea } from '@/chat/ui/textarea';
import { CommitFailureNotice } from './source-control-recovery';
import { useEffect, useRef, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { SourceControlSelect } from './source-control-select';
import { RefreshCw, Save, Sparkles, Square, TriangleAlert, X } from 'lucide-react';
import { AppService, type CommitMessageRecipe } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { CommitActions, type CommitActionsProps } from './source-control-commit-actions';
import { useSidebarPreferences } from '@/chat/lib/use-sidebar-preferences';
import { commitMessageRows } from '@/chat/lib/source-control';
import { cn } from '@/lib/class-names';
import { CommitRecipeFields, useCommitValidation } from './commit-recipe-fields';
import {
  defaultSaveTarget,
  readRepositoryAI,
  globalAIKey,
  repositoryAIKey,
  readCommitSettings,
  resolveCommitSettings,
  sameCommitRecipe,
  type SaveTarget,
} from '@/chat/lib/commit-recipe';

function useCommitRecipe(repository: string) {
  const { shell } = useShell();
  const [global, setGlobal] = useSidebarPreferences(globalAIKey, readCommitSettings);
  const [local, setLocal] = useSidebarPreferences(repositoryAIKey(repository), readRepositoryAI);
  return { global, setGlobal, local, setLocal, ...resolveCommitSettings(global, local, shell.defaultAgent, shell.available) };
}

function SaveTargetPicker({ value, onChange }: { value: SaveTarget; onChange: (next: SaveTarget) => void }) {
  return (
    <div className="space-y-2">
      <span className="block text-xs font-medium">保存预设</span>
      <SourceControlSelect
        label="保存预设"
        value={value}
        options={{ repo: '仅保存到此存储库', global: '保存为所有存储库的默认值' }}
        onChange={(next) => onChange(next === 'repo' ? 'repo' : 'global')}
      />
    </div>
  );
}

function GenerationDialog({
  settings,
  close,
  generate,
  disabled,
}: {
  settings: ReturnType<typeof useCommitRecipe>;
  close: () => void;
  generate: (value: CommitMessageRecipe) => void;
  disabled: boolean;
}) {
  const { global, setGlobal, local, setLocal, current } = settings;
  const [draft, setDraft] = useState<CommitMessageRecipe | null>(null);
  const value = draft ?? current;
  const [target, setTarget] = useState<SaveTarget>(defaultSaveTarget);
  const [feedback, setFeedback] = useState('');
  const { valid, error } = useCommitValidation(value);
  const savedGlobal = sameCommitRecipe(global.recipe, value);
  const savedRepo = local.override && sameCommitRecipe(local, value);
  const saved = target === 'global' ? savedGlobal : savedRepo;
  useEffect(() => {
    if (!feedback) return;
    const id = window.setTimeout(() => setFeedback(''), 2500);
    return () => window.clearTimeout(id);
  }, [feedback]);
  const save = () => {
    if (!valid || saved) return;
    const recipe = { ...value, agentArgs: value.agentArgs.trim(), prompt: value.prompt.trim() };
    setDraft(value);
    const persisted =
      target === 'global'
        ? setGlobal((prev) => ({ ...prev, recipe, followDefault: false }))
        : setLocal((prev) => ({ ...prev, ...recipe, override: true }));
    setFeedback(
      !persisted
        ? '存储不可用，预设仅在本次运行中生效'
        : target === 'repo'
          ? '已为此存储库保存提交信息预设'
          : '已将提交信息预设保存为全局默认值',
    );
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-[2px]" />
        <Dialog.Content
          data-commit-generation-dialog=""
          className="border-floating-border text-foreground fixed top-1/2 left-1/2 z-[101] grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl min-w-0 -translate-1/2 grid-cols-[minmax(0,1fr)] gap-4 overflow-x-hidden overflow-y-auto rounded-lg border bg-(--dialog-surface) p-4 shadow-floating outline-none"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <header className="flex flex-col gap-2 pr-7">
            <Dialog.Title className="text-sm font-semibold">生成提交信息</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">为此运行选择智能体和提示词模板</Dialog.Description>
          </header>
          <CommitRecipeFields
            value={value}
            setValue={(next) => {
              setDraft(next);
              setFeedback('');
            }}
          />
          {!(savedRepo && savedGlobal) && (
            <SaveTargetPicker
              value={target}
              onChange={(next) => {
                setTarget(next);
                setFeedback('');
              }}
            />
          )}
          {error && (
            <p
              role="alert"
              className="border-destructive/30 bg-destructive/5 text-destructive flex items-start gap-1.5 rounded-md border px-3 py-2 text-xs"
            >
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              {error}
            </p>
          )}
          <footer className="flex flex-wrap items-center justify-end gap-2">
            <span role="status" className="text-muted-foreground text-xs">
              {feedback}
            </span>
            {!saved && (
              <Button type="button" size="sm" variant="outline" disabled={!valid} onClick={save}>
                <Save className="size-4" />
                保存默认值
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={!valid || disabled}
              onClick={() => {
                close();
                generate(value);
              }}
            >
              <Sparkles className="size-4" />
              生成
            </Button>
          </footer>
          <Dialog.Close
            aria-label="关闭"
            className="focus-visible:ring-ring/50 absolute top-4 right-4 rounded-xs opacity-70 outline-none hover:opacity-100 focus-visible:ring-[3px]"
          >
            <X className="size-4" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function CommitArea({ repository, ...props }: CommitActionsProps & { repository: string }) {
  const { disabled, staged, showComposer } = props;
  const { shell, actions } = useShell();
  const { workspace, commitDraft } = shell;
  const settings = useCommitRecipe(repository);
  const { enabled, configured, current } = settings;
  const [dialog, showDialog] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const blockGenerate = disabled || !staged || !!commitDraft.trim();
  const generateHint = !staged
    ? '至少暂存一个文件以生成消息'
    : commitDraft.trim()
      ? '清除消息以重新生成'
      : !settings.current.agent
        ? '在设置 -> Git -> 源代码管理 AI 中选择智能体'
        : undefined;
  useEffect(() => () => request.current?.abort(), []);
  function cancel() {
    request.current?.abort();
    request.current = null;
    setGenerating(false);
  }
  function generate(recipe: CommitMessageRecipe) {
    if (blockGenerate || request.current) return;
    setError('');
    setGenerating(true);
    const ctrl = new AbortController();
    request.current = ctrl;
    void AppService.generateCommitMessage
      .with({ signal: ctrl.signal })(workspace.path, workspace.branch, recipe)
      .then(
        (text) => {
          if (!ctrl.signal.aborted) actions.setCommitDraft(text);
        },
        (e) => {
          if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : '生成提交信息失败');
        },
      )
      .finally(() => {
        if (!ctrl.signal.aborted) {
          request.current = null;
          setGenerating(false);
        }
      });
  }
  return (
    <div className="px-2 pb-1">
      {showComposer && (
        <div className="relative">
          <Textarea variant="plain"
            rows={commitMessageRows(commitDraft)}
            value={commitDraft}
            spellCheck={false}
            disabled={disabled || !staged}
            aria-describedby={
              [shell.commitFailure && 'commit-area-error', shell.remoteFailure && 'commit-area-remote-error']
                .filter(Boolean)
                .join(' ') || undefined
            }
            aria-label="提交信息"
            placeholder="信息"
            onChange={(e) => {
              if (request.current) cancel();
              actions.setCommitDraft(e.target.value);
            }}
            className={cn(
              'border-input bg-background text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring disabled:border-input disabled:bg-background disabled:text-foreground dark:bg-input/30 dark:disabled:bg-input/30 mt-0.5 min-h-14 w-full resize-none appearance-none rounded-md border px-2 py-1.5 text-[13px] outline-none focus-visible:ring-1 disabled:cursor-not-allowed',
              enabled && 'pr-8',
            )}
          />
          {enabled &&
            (generating ? (
              <Button variant="plain"
                type="button"
                className="group text-muted-foreground hover:bg-destructive/10 hover:text-destructive absolute top-1.5 right-1.5 inline-flex size-5 items-center justify-center rounded"
                tooltip
                aria-label="正在生成提交信息，单击停止"
                onClick={cancel}
              >
                <RefreshCw className="size-3.5 animate-spin group-hover:hidden" />
                <Square className="hidden size-3.5 fill-current group-hover:block" />
              </Button>
            ) : (
              <Button variant="plain"
                type="button"
                aria-disabled={blockGenerate}
                tooltip={generateHint || true}
                aria-label="使用 AI 生成提交信息"
                onClick={() => {
                  if (!blockGenerate) {
                    if (configured) generate(current);
                    else showDialog(true);
                  }
                }}
                className="text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:ring-ring absolute top-1.5 right-1.5 inline-flex size-5 items-center justify-center rounded focus-visible:ring-1 aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
              >
                <Sparkles className="size-3.5" />
              </Button>
            ))}
        </div>
      )}
      <CommitActions {...props} />
      {shell.commitFailure && <CommitFailureNotice failure={shell.commitFailure} disabled={disabled} repository={repository} />}
      {error && (
        <p role="alert" className="text-destructive mt-1 text-xs">
          {error}
        </p>
      )}
      {dialog && (
        <GenerationDialog settings={settings} disabled={blockGenerate} close={() => showDialog(false)} generate={generate} />
      )}
    </div>
  );
}
