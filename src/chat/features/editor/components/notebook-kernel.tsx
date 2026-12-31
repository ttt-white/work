import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { SelectField } from '@/chat/ui/select';
import { useCallback, useRef, useState } from 'react';
import { ChevronDown, Eraser, FastForward, Loader2, Play, RotateCcw, Square } from 'lucide-react';
import * as Dialog from '@/chat/ui/dialog-base';
import { isMyGo } from 'mygo-runtime';
import { AppService } from '@/mygo';
import { useShellActions, type FileTabState } from '@/chat/store';
import { closeNotebook, interruptNotebook, runNotebook, useNotebookSession } from '@/chat/features/editor/lib/notebook-sessions';
import { applyCellResult, type Notebook } from '@/chat/features/editor/lib/notebook-document';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { Button } from '@/chat/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';

type Run = { cells: { index: number; code: string }[]; source: string; restart: boolean; environment?: string };

export function useNotebookKernel(tab: FileTabState, book: Notebook | undefined, readOnly: boolean, clear: () => void) {
  const actions = useShellActions();
  const state = useNotebookSession(tab);
  const [picker, setPicker] = useState(false);
  const [pending, ask] = useState<Run>();
  const cancel = useRef<HTMLButtonElement>(null);
  const { projectPath, path } = tab;
  const load = useCallback(
    (signal: AbortSignal) => AppService.notebookEnvironments.with({ signal })(projectPath, path),
    [projectPath, path],
  );
  const { value: environments, loading, error } = useScopedRead(isMyGo() && (picker || !!pending), load, path);
  const selected = pending?.environment ?? state.environment;
  const python = environments?.includes(selected) ? selected : (environments?.[0] ?? '');
  const busy = !!state.controller;
  const runnable = book?.language?.toLowerCase() === 'python' && isMyGo();
  const canRun = !readOnly && !busy && runnable;
  const hasCode = book?.cells.some((c) => c.kind === 'code');
  const start = (request: Run, env: string) => {
    ask(undefined);
    if (!canRun || !env || book?.content !== request.source || tab.path !== path) return;
    if (request.restart || (state.handle && state.environment !== env)) closeNotebook(tab, env);
    void runNotebook(tab, env, request.source, request.cells, (source, index, raw) => {
      const result = applyCellResult(source, index, raw);
      if (!actions.editDocument(tab.id, source, result.next, true)) throw new Error('笔记本状态已改变，运行结果未覆盖原有内容');
      return result;
    });
  };
  const run = (which: number | 'all' | 'restart') => {
    if (!canRun || !book) return;
    const cells = book.cells.flatMap((c, index) =>
      c.kind === 'code' && (which === 'all' || which === index) ? [{ index, code: c.source }] : [],
    );
    if (!cells.length && which !== 'restart') return;
    const request = { cells, source: book.content, restart: which === 'restart' };
    if (state.handle && state.trustedSource === book.content) start(request, state.environment);
    else ask(request);
  };
  const reason = !runnable ? '仅支持在桌面端运行本地 Python 笔记本' : '';
  const message =
    error ||
    (!loading && !environments?.length ? '未找到 Python。请在项目 .venv 或系统 PATH 中配置带有 ipykernel 的 Python 环境。' : '');
  const current = busy
    ? state.interrupting
      ? '正在中断…'
      : state.current === null
        ? '正在启动…'
        : '正在运行第 ' + (state.current + 1) + ' 格'
    : state.handle
      ? '内核就绪'
      : '选择内核';
  const toolbar = (
    <>
      <DropdownMenu open={picker} onOpenChange={setPicker} modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            tooltip={reason || (busy ? current : state.environment || false)}
            className="disabled:pointer-events-auto disabled:cursor-not-allowed"
            aria-label="选择内核"
            variant="ghost-muted"
            size="xs"
            disabled={!runnable || busy}
          >
            {busy && <Loader2 className="animate-spin" />}
            {current}
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-[min(420px,85vw)]">
          {loading && <DropdownMenuItem disabled>正在查找 Python…</DropdownMenuItem>}
          {message && (
            <div role="status" className="text-muted-foreground p-2 text-xs">
              {message}
            </div>
          )}
          {environments?.map((env) => (
            <DropdownMenuItem
              key={env}
              role="menuitemradio"
              aria-checked={env === python}
              onSelect={() => {
                if (env !== state.environment) closeNotebook(tab, env);
              }}
            >
              <span className="truncate" ref={titleOnOverflow(env)}>
                {env}
              </span>
            </DropdownMenuItem>
          ))}
          {state.handle && <DropdownMenuItem onSelect={() => closeNotebook(tab)}>关闭内核</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {busy ? (
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={state.interrupting ? '强制停止内核' : '中断内核'}
          onClick={() => (state.interrupting ? closeNotebook(tab) : interruptNotebook(tab))}
        >
          <Square />
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          disabled={!canRun || !hasCode}
          className="disabled:pointer-events-auto disabled:cursor-not-allowed"
          aria-label="运行全部单元格"
          tooltip={reason || true}
          onClick={() => run('all')}
        >
          <FastForward />
        </Button>
      )}
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        disabled={!canRun || !state.handle}
        aria-label="重启内核"
        onClick={() => run('restart')}
      >
        <RotateCcw />
      </Button>
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        disabled={
          readOnly || busy || !book?.cells.some((c) => c.editable && c.kind === 'code' && (c.count !== null || c.outputs.length))
        }
        aria-label="清空所有输出"
        onClick={clear}
      >
        <Eraser />
      </Button>
    </>
  );
  const dialog = pending && (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) ask(undefined);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[140] bg-black/40" />
        <Dialog.Content
          className="bg-popover text-popover-foreground shadow-floating fixed top-1/2 left-1/2 z-[141] flex w-[calc(100%-2rem)] max-w-md -translate-1/2 flex-col gap-3 rounded-xl border p-4"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            cancel.current?.focus();
          }}
        >
          <Dialog.Title className="text-sm font-semibold">信任并运行此笔记本？</Dialog.Title>
          <Dialog.Description className="text-muted-foreground text-xs leading-5 wrap-anywhere">
            「{tab.title}」中的代码和所选 Python 环境将以你的本机权限运行，可以读写文件或访问网络。请仅运行你信任的代码。
            {state.handle &&
              (pending.restart || (python && state.environment !== python)
                ? '确认后将重启内核，清除内存中的变量。'
                : '内容已更改，请确认是否在当前内核中继续运行。')}
          </Dialog.Description>
          {loading ? (
            <span role="status" className="text-xs">
              正在查找 Python…
            </span>
          ) : message ? (
            <span role="alert" className="text-destructive text-xs">
              {message}
            </span>
          ) : (
            <SelectField
              label="Python 解释器"
              density="compact"
              value={python}
              options={(environments ?? []).map((value) => ({ value, label: value }))}
              change={(environment) => ask({ ...pending, environment })}
            />
          )}
          {pending.source !== book?.content && (
            <p role="alert" className="text-destructive text-xs">
              笔记本已更改，请取消后重新运行。
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button ref={cancel} type="button" size="sm" variant="outline">
                取消
              </Button>
            </Dialog.Close>
            <Button
              type="button"
              size="sm"
              disabled={!canRun || pending.source !== book?.content || !environments?.includes(python)}
              onClick={() => start(pending, python)}
            >
              信任并运行
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
  const runButton = (index: number) => (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost-muted"
      disabled={!canRun}
      className="disabled:pointer-events-auto disabled:cursor-not-allowed"
      tooltip={reason || (canRun ? '运行单元格 (Shift+Enter)' : current)}
      aria-keyshortcuts={canRun ? 'Shift+Enter' : undefined}
      aria-label="运行单元格"
      onClick={() => run(index)}
    >
      {state.current === index ? <Loader2 className="animate-spin" /> : <Play />}
    </Button>
  );
  return { busy, toolbar, dialog, runButton, run, error: state.error };
}
