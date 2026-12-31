import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, SquareTerminal } from 'lucide-react';
import { AppService, type OrchestrationRun } from '@/mygo';
import { terminalChoiceKeys } from '@/chat/features/terminal/lib/terminal-handoff';
import { useWorkerTerminalPrompt } from '@/chat/features/orchestration/lib/worker-terminal-prompt';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { refreshWorkerFeed } from '@/chat/features/orchestration/lib/use-worker-feed';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Decision } from '../../automations/components/shared';

export function WorkerTerminalPrompt({ run, index }: { run: OrchestrationRun; index: number }) {
  const w = run.workers[index]!;
  const task = run.config.tasks[index]!;
  const prompt = useWorkerTerminalPrompt(w.dispatchId || '');
  const { actions } = useShell();
  const [spent, setSpent] = useState('');
  const [adopt, setAdopt] = useState(false);
  const op = useOperation(refreshWorkerFeed);
  const frame = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    // Prefer the actual selection to a banner or the long theme preview.
    const selected = el.querySelector<HTMLElement>('[data-choice]');
    el.scrollTop = selected ? selected.offsetTop - el.clientHeight / 3 : el.scrollHeight;
  }, [prompt?.id]);
  if (w.status !== 'interacting' || !w.dispatchId || !w.owned || w.takenOver) return null;
  const interactive = !prompt?.submitted || task.nativeApproval || task.agent === 'antigravity';
  const disabled = !prompt || op.busy || spent === prompt.id;
  const send = (key: string) => {
    if (!prompt || disabled) return;
    void op.run(async () => {
      await AppService.sendOrchestrationKey(w.dispatchId!, prompt.id, key);
      setSpent(prompt.id);
    });
  };
  const options = terminalChoiceKeys(prompt?.screen ?? '');
  return (
    <section
      data-worker-terminal-prompt={w.dispatchId}
      className="bg-card text-foreground grid min-w-0 gap-2 rounded-lg border border-amber-500/40 p-3 text-xs"
    >
      <div className="flex items-center gap-2 font-medium">
        <SquareTerminal className="size-4" />
        工作者 {index + 1} · 终端等待操作
      </div>
      {prompt ? (
        <>
          <pre
            ref={frame}
            tabIndex={0}
            className="bg-muted relative max-h-44 overflow-auto rounded-md p-2 font-mono leading-relaxed whitespace-pre select-text"
            dir="ltr"
          >
            {prompt.screen.split('\n').map((line, i) => {
              const selected = /^\s*[❯›]/u.test(line);
              return (
                <span
                  key={i}
                  data-choice={selected || undefined}
                  className={selected ? 'bg-accent text-accent-foreground font-semibold' : undefined}
                >
                  {i > 0 ? '\n' : ''}
                  {line}
                </span>
              );
            })}
          </pre>
          <p className="text-muted-foreground">
            {interactive
              ? '请核对终端画面，点击后将直接发送对应按键。'
              : '未开启原生审批。可按 Esc 取消提示，或接管终端自行处理。'}
          </p>
        </>
      ) : (
        <p>请在监听此终端的窗口核对当前画面，或接管终端。</p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button size="xs" variant="ghost-muted" className="mr-auto" onClick={() => setAdopt(true)}>
          接管终端
        </Button>
        {prompt && (
          <>
            <Button size="xs" variant="outline" disabled={disabled} onClick={() => send('Escape')}>
              Esc
            </Button>
            {interactive && (
              <>
                {options.map((key) => (
                  <Button key={key} size="xs" variant="outline" disabled={disabled} onClick={() => send(key)}>
                    {key}
                  </Button>
                ))}
                <Button
                  size="icon-xs"
                  variant="outline"
                  aria-label="终端向上选择"
                  disabled={disabled}
                  onClick={() => send('ArrowUp')}
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="icon-xs"
                  variant="outline"
                  aria-label="终端向下选择"
                  disabled={disabled}
                  onClick={() => send('ArrowDown')}
                >
                  <ArrowDown />
                </Button>
                <Button size="xs" variant="outline" disabled={disabled} onClick={() => send('Enter')}>
                  <CornerDownLeft />
                  Enter
                </Button>
              </>
            )}
          </>
        )}
      </div>
      {op.error && (
        <p role="alert" className="text-destructive">
          {op.error}
        </p>
      )}
      {adopt && (
        <Decision
          destructive={false}
          title="接管工作者终端？"
          confirm="接管"
          busy={op.busy}
          onCancel={() => setAdopt(false)}
          onConfirm={() => void op.run(() => actions.adoptWorkerTerminal(run, index)).then(() => setAdopt(false))}
        >
          当前派发会停止，依赖它的任务将跳过。终端会保留并交给你操作。
        </Decision>
      )}
    </section>
  );
}
