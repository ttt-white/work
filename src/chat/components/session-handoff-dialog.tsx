import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService } from '@/mygo';
import { AGENT_NAMES, AGENT_ORDER, selectModel } from '@/chat/data';
import { useShell, type ShellState } from '@/chat/store';
import { buildSessionHandoffPrompt, type SessionHandoffContext } from '@/chat/lib/session-handoff';
import { vaultMessages, vaultPreviewText } from '@/chat/lib/vault-view';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/chat/ui/dialog';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@/chat/ui/select';
import { AgentLaunchPicker, type LaunchOptions } from './automations/agent-picker';

// One mounted dialog owns one request, including any pending transcript read.
export function SessionHandoffDialog({ request }: { request: NonNullable<ShellState['handoffRequest']> }) {
  const { shell, actions } = useShell();
  const { record, groupId, nonce, trigger } = request;
  const field = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const started = useRef(false);
  const [starting, setStarting] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<SessionHandoffContext>('focused');
  const [pick, setPick] = useState<LaunchOptions | null>(null);
  const source = AGENT_ORDER.find((id) => id === record.agent);
  const sourceLabel = source ? AGENT_NAMES[source] : '历史智能体';
  const title = vaultPreviewText(record.title) || '当前会话';
  const available = shell.available.filter((id) => shell.catalog[id].length > 0);
  const agent =
    available.find((id) => id === pick?.agent) ??
    available.find((id) => id === shell.defaultAgent) ??
    available.find((id) => id === source) ??
    available[0];
  const current: LaunchOptions =
    pick && pick.agent === agent
      ? pick
      : { agent: agent ?? '', surface: 'chat', model: '', effort: '', fast: false, allowEdits: false, extraAgentArgs: '' };
  const hasFull = isMyGo() && !!record.filePath;
  const disabled = starting || shell.catalogBusy;
  const canStart = !!agent && (!current.model || shell.catalog[agent].some((row) => row.value === current.model)) && !disabled;
  const close = () => {
    pending.current?.abort();
    actions.consumeSessionHandoff(nonce);
  };
  const focusField = () => {
    const node = field.current;
    (node?.querySelector<HTMLButtonElement>('[data-handoff-model-trigger]:not(:disabled)') ?? node)?.focus({
      preventScroll: true,
    });
  };
  useLayoutEffect(() => {
    if (!disabled && document.activeElement === field.current) focusField();
  }, [disabled, agent]);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!starting) return;
    const timer = window.setTimeout(() => setSpinning(true), 200);
    return () => window.clearTimeout(timer);
  }, [starting]);
  const start = async () => {
    if (!agent || !canStart || pending.current) return;
    const attempt = new AbortController();
    pending.current = attempt;
    setStarting(true);
    setSpinning(false);
    setError('');
    try {
      let transcript;
      if (mode === 'full') {
        if (!hasFull) throw new Error('此会话没有可读取的本地完整记录');
        const detail = await AppService.sessionDetail.with({ signal: attempt.signal })(record.filePath, record.agent);
        if (attempt.signal.aborted) return;
        if (detail.id !== record.id || detail.agent !== record.agent || detail.filePath !== record.filePath)
          throw new Error('会话记录已变化，请重新打开');
        transcript = vaultMessages(detail);
        if (!transcript.some((message) => message.markdown.trim())) throw new Error('没有可用于在新会话中继续的上下文');
      }
      const prompt = buildSessionHandoffPrompt({ ...record, messages: vaultMessages(record), agent: sourceLabel }, mode, transcript);
      const selection = selectModel(
        shell.catalog[agent],
        current.model ? { model: current.model, effort: current.effort || 'default', fastMode: current.fast } : undefined,
      );
      actions.handOffSessionRecord(
        record,
        groupId,
        agent,
        prompt,
        selection,
        current.surface === 'terminal' ? 'terminal' : 'chat',
      );
      started.current = true;
      close();
    } catch (e) {
      if (!attempt.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!attempt.signal.aborted) {
        pending.current = null;
        setStarting(false);
      }
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        data-session-handoff=""
        data-size="form"
        showClose={false}
        className="grid max-w-[480px] grid-cols-[minmax(0,1fr)] gap-3 bg-(--dialog-surface) p-4"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusField();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!started.current && trigger?.isConnected) trigger.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="gap-0.5">
          <DialogTitle className="text-[15px] leading-[22px] font-semibold break-words">交接给其他智能体</DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs leading-normal wrap-anywhere">
            {sourceLabel ? '来自 ' + sourceLabel + ' · ' : ''}
            {title} · 原会话保持不变
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-1.5 outline-none" ref={field} tabIndex={-1} role="group" aria-label="智能体">
          <span className="text-[13px] leading-5 font-medium">智能体</span>
          <AgentLaunchPicker
            handoff
            disabled={disabled || !agent}
            c={current}
            update={(change) => {
              setError('');
              setPick({ ...current, ...change });
            }}
          />
          {shell.catalogBusy ? (
            <p className="text-muted-foreground text-xs">正在此工作区主机上检测智能体…</p>
          ) : !agent ? (
            <p className="text-muted-foreground text-xs">
              未在此工作区主机上检测到已启用的智能体。
              <Button type="button" variant="link" size="xs" onClick={() => void actions.refreshModels()}>
                重试
              </Button>
            </p>
          ) : null}
        </div>
        <div className="grid min-w-0 gap-1.5">
          <span className="text-[13px] leading-5 font-medium">上下文</span>
          <Select
            value={mode}
            disabled={disabled}
            onValueChange={(value) => {
              if (value === 'full' || value === 'focused') {
                setMode(value);
                setError('');
              }
            }}
          >
            <SelectTrigger aria-label="交接上下文" size="sm" className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="focused">最新状态（推荐）</SelectItem>
                <SelectItem value="full" disabled={!hasFull}>
                  完整记录
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          {mode === 'full' && <p className="text-muted-foreground text-xs">速度较慢，并会消耗更多套餐额度或 API 额度</p>}
        </div>
        {error && (
          <p role="alert" className="text-destructive text-[13px] break-words">
            {error}
          </p>
        )}
        <DialogFooter className="mt-2 flex-wrap [&_[data-slot=button]]:text-[13px]">
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm">
              取消
            </Button>
          </DialogClose>
          <Button type="button" size="sm" disabled={!canStart} onClick={() => void start()}>
            {spinning && starting && <Loader2 className="size-3.5 animate-spin" />}
            {starting ? '正在启动…' : '开始会话'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
