import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Channel } from 'mygo-runtime';
import { Terminal } from '@/chat/features/terminal/lib/xterm';
import { createTerminalWriter } from '@/chat/features/terminal/lib/terminal-input';
import { AppService } from '@/mygo';
import { Button } from '@/chat/ui/button';
import '@xterm/xterm/css/xterm.css';

export default function InstallationTerminal({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!host.current) return;
    setProblem('');
    const style = getComputedStyle(host.current);
    const terminal = new Terminal({
      fontSize: 12,
      cursorBlink: true,
      scrollback: 10000,
      theme: { background: style.backgroundColor, foreground: style.color, cursor: style.color },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);
    const controller = new AbortController();
    const write = createTerminalWriter((pty, data) => AppService.terminalWrite(pty, data));
    const input = terminal.onData((data) => {
      void write(id, data).catch((error: unknown) => {
        if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
      });
    });
    const observer = new ResizeObserver(() => {
      if (!host.current?.clientWidth || !host.current.clientHeight) return;
      fit.fit();
      void AppService.terminalResize(id, terminal.cols, terminal.rows).catch(() => {});
    });
    observer.observe(host.current);
    void AppService.terminalAttach
      .with({ signal: controller.signal })(
        id,
        new Channel<string>((chunk) => {
          if (!controller.signal.aborted) terminal.write(Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0)));
        }),
      )
      .then(() => {
        if (!controller.signal.aborted) terminal.options.disableStdin = true;
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
      });
    return () => {
      controller.abort();
      observer.disconnect();
      input.dispose();
      terminal.dispose();
    };
  }, [id, retry]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        ref={host}
        aria-label="安装日志终端"
        data-workbench-shortcut-scope="terminal"
        className="bg-background text-foreground h-72 min-w-0 overflow-hidden rounded-md border p-2"
      />
      {problem && (
        <p role="alert" className="text-destructive text-xs">
          {problem}{' '}
          <Button type="button" variant="outline" size="xs" onClick={() => setRetry((value) => value + 1)}>
            重新连接日志
          </Button>
        </p>
      )}
    </div>
  );
}
