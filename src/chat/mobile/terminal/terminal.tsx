import { useConfirm } from '../shared/confirm';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as Xterm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  CircleStop,
  Plus,
  SlidersHorizontal,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { useMemo, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { RemoteTask } from '../../../mygo';
import { message, type Batch } from '../connection/client';
import { replayTerminal } from './terminal-replay';
import { terminalInput } from './terminal-input';
import { useStream } from '../shared/stream';
import { TerminalTools, type TerminalPrefs } from './terminal-tools';
import { HideKeyboard, Notice, State } from '../shared/ui';
import { useAction, when } from '../shared/helpers';
import type { PaneProps } from '../workbench';

export default function Terminal(props: PaneProps) {
  const { tasks, workspace, call, connected, reloadTasks } = props;
  const sessions = tasks.filter((t) => t.kind === 'terminal' && t.workspace === workspace.path).reverse();
  const [prefs, setPrefs] = useState<TerminalPrefs>({ font: 13, commands: [] });
  const [tools, setTools] = useState(false);
  const [selected, setSelected] = useState('');
  const confirmClose = useConfirm(call);
  const active = sessions.find((t) => t.id === selected) ?? sessions.find((t) => !t.done) ?? sessions[0];
  const { busy, run, notice } = useAction();
  const start = () =>
    void run(async () => {
      if (!connected) return;
      try {
        const result = await call('terminalStart', {
          workspacePath: workspace.path,
          agent: '',
          sessionId: '',
          model: '',
          command: '',
          cols: 50,
          rows: 24,
        });
        setSelected(result.id);
      } finally {
        await reloadTasks(true);
      }
    });
  return (
    <>
      {notice}
      {active ? (
        <>
          <div className="pane-toolbar flex shrink-0 items-center gap-2 px-3 py-1">
            <label className="relative flex min-h-11 min-w-0 flex-1 items-center gap-2 text-sm">
              <SquareTerminal size={18} />
              <span className="truncate">
                终端 {sessions.length - sessions.indexOf(active)} · {active.done ? '已结束' : when(active.startedAt)}
              </span>
              <ChevronDown size={15} />
              <select
                aria-label="终端会话"
                className="absolute inset-0 w-full opacity-0"
                value={active.id}
                onChange={(e) => setSelected(e.target.value)}
              >
                {sessions.map((t, i) => (
                  <option key={t.id} value={t.id}>
                    终端 {sessions.length - i} · {when(t.startedAt)} {t.done ? '已结束' : '运行中'}
                  </option>
                ))}
              </select>
            </label>
            <button className="icon" aria-label="终端工具" onClick={() => setTools(true)}>
              <SlidersHorizontal size={18} />
            </button>
            <button aria-label="新建终端" className="icon" disabled={!connected || busy} onClick={start}>
              <Plus size={19} />
            </button>
            <button
              aria-label="结束终端"
              className="icon text-bad"
              disabled={!connected || busy || active.done}
              onClick={async () => {
                if (
                  await confirmClose('结束这个终端及其中运行的进程？', {
                    title: '结束终端',
                    confirmLabel: '结束',
                    destructive: true,
                  })
                )
                  void run(async () => {
                    await call('terminalClose', active.id);
                    await reloadTasks(true);
                  });
              }}
            >
              <Trash2 size={17} />
            </button>
          </div>
          <Screen
            key={active.id}
            props={props}
            task={active}
            prefs={prefs}
            save={setPrefs}
            tools={tools}
            close={() => setTools(false)}
          />
        </>
      ) : (
        <>
          <State icon={SquareTerminal} title="远程终端">
            命令会在主机项目目录中执行。浏览器断开连接后，终端仍会运行。
          </State>
          <div className="p-4">
            <button className="action" disabled={!connected || busy} onClick={start}>
              <Plus size={20} />
              新建终端
            </button>
          </div>
        </>
      )}
    </>
  );
}

function Screen({
  props,
  task,
  prefs,
  save,
  tools,
  close,
}: {
  props: PaneProps;
  task: RemoteTask;
  prefs: TerminalPrefs;
  save: (p: TerminalPrefs) => void;
  tools: boolean;
  close: () => void;
}) {
  const { connected, visible, call } = props;
  const confirmReplace = useConfirm(call);
  const mount = useRef<HTMLDivElement>(null);
  const terminal = useRef<Xterm | null>(null);
  const [input, setInput] = props.draft('terminal:' + task.id);
  const [error, setError] = useState('');

  const [title, setTitle] = useState('');
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  const queue = useMemo(
    () =>
      terminalInput(
        (text) => call('terminalWrite', task.id, text),
        (e) => setError(message(e)),
      ),
    [call, task.id],
  );
  const {
    done,
    error: readError,
    retry,
  } = useStream(props, task.id, 'terminal', (batch: Batch) => {
    if (batch.Gap) terminal.current?.writeln('\r\n[仅显示主机保留的输出]');
    if (batch.Data) replayTerminal(batch.Data, (bytes) => terminal.current?.write(bytes));
  });
  const enabled = connected && !task.done && !done;
  const send = (data: string) => (enabled && visible && navigator.onLine ? queue.send(data) : Promise.resolve(false));
  const sendKeys = useEffectEvent((data: string) => {
    void send(data);
  });
  const submit = async () => {
    if (submitting.current || !enabled || !input) return;
    submitting.current = true;
    setSending(true);
    const command = input;
    try {
      const sent = await send(command + '\r');
      if (sent) {
        setInput('', command);
        setError('');
      } else setError((previous) => previous || '未确认命令是否送达。已保留输入，请先核对终端。');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  };
  const resize = useEffectEvent((cols: number, rows: number) => {
    if (!enabled || !visible) return;
    void call('terminalResize', task.id, cols, rows).catch((e) => setError(message(e)));
  });
  const fit = useRef<FitAddon | null>(null);
  useEffect(() => {
    const element = mount.current!;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const term = new Xterm({
      fontSize: 13,
      lineHeight: 1.18,
      fontFamily: 'Menlo, Consolas, monospace',
      scrollback: 3000,
      allowProposedApi: false,
      cursorBlink: !reducedMotion.matches,
      minimumContrastRatio: 4.5,
      theme: { background: '#1a1b26', foreground: '#e0e4f5', cursor: '#c0caf5' },
    });
    const addon = new FitAddon();
    term.loadAddon(addon);
    term.open(element);
    terminal.current = term;
    const updateMotion = () => {
      term.options.cursorBlink = !reducedMotion.matches;
    };
    reducedMotion.addEventListener('change', updateMotion);

    fit.current = addon;
    term.onData((data) => sendKeys(data));
    term.onTitleChange((name) => setTitle(name.slice(0, 100)));
    term.onResize(({ cols, rows }) => resize(cols, rows));
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth && element.offsetHeight) addon.fit();
    });
    observer.observe(element);
    return () => {
      reducedMotion.removeEventListener('change', updateMotion);
      observer.disconnect();
      term.dispose();
      terminal.current = null;
      fit.current = null;
    };
  }, []);
  useEffect(() => {
    const view = terminal.current;
    if (view && view.options.fontSize !== prefs.font) {
      view.options.fontSize = prefs.font;
      if (visible) fit.current?.fit();
    }
  }, [prefs.font, visible]);
  useEffect(() => {
    const t = terminal.current;
    if (t) {
      t.options.disableStdin = !enabled || !visible;
      if (visible && enabled) {
        fit.current?.fit();
        resize(t.cols, t.rows);
      }
    }
    const offline = queue.clear;
    window.addEventListener('offline', offline);
    return () => {
      offline();
      window.removeEventListener('offline', offline);
    };
  }, [enabled, queue, visible]);
  return (
    <>
      {tools && (
        <TerminalTools
          terminal={terminal}
          close={close}
          prefs={prefs}
          save={save}
          disabled={!enabled || sending}
          insert={async (value) => {
            if (input && !(await confirmReplace('替换尚未发送的命令？', { title: '替换命令', confirmLabel: '替换' }))) return;
            setInput(value);
            close();
          }}
        />
      )}
      <Notice text={error} clear={() => setError('')} />
      {readError && connected && (
        <button className="quiet" onClick={retry}>
          恢复输出 · {readError}
        </button>
      )}
      <div className="terminal-screen flex min-h-16 flex-1 flex-col bg-[#1a1b26] p-2">
        <div ref={mount} aria-label="终端输出" className="min-h-0 flex-1 overflow-hidden" />
        {title && <p className="truncate pt-1 text-[0.6875rem] text-slate-400">{title}</p>}
      </div>
      {done || task.done ? (
        <>
          <p className="hint flex items-center justify-center gap-2 py-3">
            <CircleStop size={15} />
            终端已结束
          </p>
          {input && (
            <div className="flex shrink-0 gap-2 px-2 pb-2">
              <input aria-label="未发送的命令" className="field flex-1 font-mono" value={input} readOnly />
              <button className="quiet" onClick={() => setInput('')}>
                清除草稿
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="terminal-keys flex shrink-0 gap-1 overflow-x-auto px-2 py-1.5">
            {(
              [
                ['Ctrl C', '\x03'],
                ['Esc', '\x1b'],
                ['Tab', '\t'],
                ['上', '\x1b[A'],
                ['下', '\x1b[B'],
                ['左', '\x1b[D'],
                ['右', '\x1b[C'],
                ['回车', '\r'],
                ['Ctrl A', '\x01'],
                ['Ctrl E', '\x05'],
                ['Ctrl L', '\x0c'],
                ['Ctrl R', '\x12'],
                ['Ctrl U', '\x15'],
                ['Home', '\x1b[H'],
                ['End', '\x1b[F'],
              ] as const
            ).map(([label, key]) => (
              <button
                className="bg-panel flex min-h-11 min-w-11 flex-1 shrink-0 items-center justify-center rounded-lg px-2 text-[0.8125rem] whitespace-nowrap"
                aria-label={label}
                disabled={!enabled}
                key={label}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void send(key)}
              >
                {label === '上' ? (
                  <ArrowUp size={16} />
                ) : label === '下' ? (
                  <ArrowDown size={16} />
                ) : label === '左' ? (
                  <ArrowLeft size={16} />
                ) : label === '右' ? (
                  <ArrowRight size={16} />
                ) : (
                  label
                )}
              </button>
            ))}
          </div>
          <form
            className="command-form flex shrink-0 gap-2 px-2 pb-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <HideKeyboard />
            <input
              className="field min-h-11 flex-1 font-mono text-base"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="终端命令"
              enterKeyHint="send"
              maxLength={16000}
              readOnly={sending}
              placeholder="输入命令，或点按终端"
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              disabled={!enabled}
            />
            <button
              className="prominent min-h-11 rounded-xl px-4 text-sm font-medium"
              onPointerDown={(event) => event.preventDefault()}
              disabled={!enabled || !input || sending}
              aria-busy={sending}
            >
              执行
            </button>
          </form>
        </>
      )}
    </>
  );
}
