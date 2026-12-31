import { useEffect, useLayoutEffect, useState } from 'react';
import type { Terminal, ILink, ILinkHandler } from '@xterm/xterm';
import { isMyGo } from 'mygo-runtime';
import { AppService, type FileLinkTarget } from '@/mygo';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { useShell } from '@/chat/store';
import { getFileLinkClickBehavior } from '@/chat/features/files/lib/file-link-preferences';
import { absoluteFilePath } from '@/chat/features/workspace/lib/workspace-drag';
import {
  containsCell,
  terminalTaskLinks,
  logicalLines,
  terminalLinkGesture,
  terminalReadings,
  verifiedTerminalLinks,
  type LinkGesture,
} from '@/chat/features/terminal/lib/terminal-links/readings';
import { parseTerminalFileUriDestination } from '@/chat/features/terminal/lib/terminal-links/terminal-file-uri-link';
import { Dialog, DialogContent, DialogFooter, DialogTitle, DialogDescription } from '@/chat/ui/dialog';
import { Button } from '@/chat/ui/button';
import { FileActionsPopover } from '../../files/components/file-action-link';
import type { FileLocation } from '../../markdown/lib/markdown-file-target';

type Point = { x: number; y: number };
type FileRequest = { target: FileLinkTarget; point: Point; location?: FileLocation | undefined; trigger: HTMLElement | null };
function screenCell(term: Terminal, point: Point) {
  const rect = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  if (
    !rect ||
    !rect.width ||
    !rect.height ||
    point.x < rect.left ||
    point.y < rect.top ||
    point.x >= rect.right ||
    point.y >= rect.bottom
  )
    return;
  return {
    x: Math.floor(((point.x - rect.left) * term.cols) / rect.width) + 1,
    y: Math.floor(((point.y - rect.top) * term.rows) / rect.height) + term.buffer.active.viewportY + 1,
  };
}
const mousePoint = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY });
const isMac = () => /Mac|iPhone|iPad/i.test(navigator.platform);
const gesture = (e: MouseEvent) => terminalLinkGesture(e, isMac(), getFileLinkClickBehavior());

export function TerminalFileLinks({
  terminal,
  ptyId,
  groupId,
  active,
}: {
  terminal: Terminal;
  ptyId: string;
  groupId: string;
  active: boolean;
}) {
  const { shell, actions } = useShell();
  const { path, branch, detached } = shell.workspace;
  const [menu, setMenu] = useState<FileRequest>();
  const [external, setExternal] = useState('');
  useEffect(() => {
    if (!active) setMenu(undefined);
  }, [active]);
  useLayoutEffect(() => {
    const term = terminal;
    if (!isMyGo() || !term?.element || !path) return;
    const controller = new AbortController(),
      { signal } = controller;
    const windows = /^([A-Za-z]:[\\/]|\\\\)/.test(path);
    const scope = { path, branch, detached };
    const element = term.element;
    const modifier = isMac() ? '⌘' : 'Ctrl';
    let generation = 0;
    let hoverController: AbortController | undefined;
    const leave = () => {
      element.removeAttribute('title');
      delete element.dataset['terminalFileLink'];
      delete element.dataset['terminalOscLink'];
    };
    const lookup = async (y: number, abort: AbortSignal, at?: Point) => {
      const buffer = term.buffer.active;
      const batch = terminalReadings(buffer, y, windows, at);
      if (!batch.candidates.length) return [];
      const matches = await AppService.resolveTerminalFiles.with({ signal: abort })(scope, ptyId, batch.candidates);
      if (signal.aborted || abort.aborted || buffer !== term.buffer.active || !matches?.length) return [];
      const fingerprints = new Set(logicalLines(buffer, y).map((line) => line.fingerprint));
      return verifiedTerminalLinks(batch, matches, fingerprints);
    };
    const open = (link: Pick<FileRequest, 'target' | 'location'>, point: Point, kind: LinkGesture) => {
      if (signal.aborted || kind === 'none') return;
      term.clearSelection();
      leave();
      const { target, location } = link;
      if (kind === 'actions') {
        setMenu({ target, point, location, trigger: element.querySelector('.xterm-helper-textarea') });
      } else if (kind === 'system') {
        void AppService.openProjectItem(path, target.path || '.', false).catch((e) =>
          actions.notifyToast(e instanceof Error ? e.message : String(e)),
        );
      } else void actions.openFileLink({ project: path, path: target.path || '.', groupId, location });
    };
    // Always hit-test mouseup against the live buffer and PTY cwd. The hover
    // callback can be pending, or xterm can be pointing at a different wrap row.
    let down: Point | undefined;
    const handled = new WeakSet<MouseEvent>();
    const activate = (e: MouseEvent) => {
      const point = mousePoint(e),
        cell = screenCell(term, point),
        kind = gesture(e);
      if (!cell || kind === 'none' || handled.has(e) || signal.aborted) return;
      if (down && (Math.abs(down.x - point.x) > 4 || Math.abs(down.y - point.y) > 4)) return;
      handled.add(e);
      const token = ++generation;
      const task=!isRemote && terminalTaskLinks(term.buffer.active,cell.y).find(link=>containsCell(link.range,cell));
      if(task){
        term.clearSelection();leave();
        void AppService.resolveOrchestrationTask.with({signal})(task.text).then(async target=>{
          if(signal.aborted || token!==generation)return;
          if(target.terminalId && await actions.focusResource(target.terminalId))return;
          if(!signal.aborted && token===generation)actions.openOrchestration(target.runId);
        }).catch(error=>{if(!signal.aborted)actions.notifyToast(error instanceof Error ? error.message : String(error))});
        return;
      }
      void lookup(cell.y, signal, cell)
        .then((found) => {
          if (token === generation && found[0] && !signal.aborted) open(found[0], point, kind);
        })
        .catch(() => {});
    };
    // OSC 8 links carry a target distinct from their visible label. A label
    // that looks like a path must never override the actual link on mouseup.
    const explicit: ILinkHandler = {
      allowNonHttpProtocols: true,
      activate: (event, text) => {
        handled.add(event);
        const kind = gesture(event),
          point = mousePoint(event);
        if (kind === 'none' || signal.aborted || (down && (Math.abs(down.x - point.x) > 4 || Math.abs(down.y - point.y) > 4)))
          return;
        const token = ++generation;
        if (/^https?:\/\//i.test(text)) {
          try {
            const url = new URL(text);
            if (url.hostname && !url.password && !url.username) {
              leave();
              setExternal(url.href);
            }
          } catch {
            /* malformed OSC 8 target */
          }
          return;
        }
        const uri = parseTerminalFileUriDestination(text, { allowUnencodedSpaces: true });
        if (!uri) return;
        void AppService.resolveTerminalFiles
          .with({ signal })(scope, ptyId, [{ path: uri.pathText, repoRoot: false }])
          .then((matches) => {
            const target = matches[0]?.target;
            if (token !== generation || !target || signal.aborted) return;
            open({ target, location: uri.line ? { line: uri.line, column: uri.column ?? 1 } : undefined }, point, kind);
          })
          .catch(() => {});
      },
      hover: (_, text) => {
        leave();
        if (!/^(?:https?|file):\//i.test(text)) return;
        element.dataset['terminalOscLink'] = text.slice(0, 256);
        element.title = text.slice(0, 1024);
      },
      leave,
    };
    term.options.linkHandler = explicit;
    const provider = term.registerLinkProvider({
      provideLinks: (y, done) => {
        hoverController?.abort();
        hoverController = new AbortController();
        const hoverSignal = hoverController.signal;
        void lookup(y, hoverSignal)
          .then((found) => {
            if (signal.aborted || hoverSignal.aborted) return;
            const links: ILink[] = found.map((link) => ({
              range: link.range,
              text: link.text,
              activate,
              hover: () => {
                leave();
                element.dataset['terminalFileLink'] = link.target.path;
                const click = getFileLinkClickBehavior() === 'actions' ? '单击查看操作，' : '';
                element.title = `${click}${modifier}+单击打开，Shift+${modifier}+单击用默认应用打开`;
              },
              leave,
            }));
            if(!isRemote)for(const task of terminalTaskLinks(term.buffer.active,y)) links.unshift({
              ...task,activate,leave,hover:()=>{leave();element.title=modifier+'+单击定位编排任务'}
            });
            done(links.length ? links : undefined);
          })
          .catch(() => {
            if (!signal.aborted && !hoverSignal.aborted) done(undefined);
          });
      },
    });
    element.addEventListener(
      'mousedown',
      (e) => {
        down = mousePoint(e);
        generation++;
        element.removeAttribute('title');
      },
      { capture: true, signal },
    );
    element.addEventListener(
      'mouseup',
      (e) => {
        if (down) activate(e);
        down = undefined;
      },
      { signal },
    );
    element.addEventListener(
      'mouseleave',
      () => {
        down = undefined;
        leave();
      },
      { signal },
    );
    const scroll = term.onScroll(leave);
    return () => {
      controller.abort();
      hoverController?.abort();
      leave();
      if (term.options.linkHandler === explicit) term.options.linkHandler = { activate: () => {} };
      provider.dispose();
      scroll.dispose();
    };
  }, [actions, path, branch, detached, ptyId, groupId, terminal]);
  if (external) {
    const close = () => setExternal('');
    return (
      <Dialog
        open
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <DialogContent data-terminal-external-link="" showClose={false} className="max-w-md gap-3 p-5">
          <DialogTitle className="text-[15px] font-semibold">在默认浏览器中打开链接？</DialogTitle>
          <DialogDescription className="bg-muted/60 text-muted-foreground max-h-40 overflow-auto rounded-md p-3 text-sm break-all select-text">
            {external}
          </DialogDescription>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={close}>
              取消
            </Button>
            <Button size="sm" asChild>
              <a href={external} target="_blank" rel="noopener noreferrer" onClick={close}>
                打开链接
              </a>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  if (menu) {
    const close = () => setMenu(undefined);
    const destination = menu.target.path || '.';
    return (
      <FileActionsPopover
        point={menu.point}
        trigger={menu.trigger}
        absolutePath={absoluteFilePath(path, menu.target.path)}
        location={menu.location}
        directory={menu.target.directory}
        close={close}
        openEditor={() => {
          close();
          void actions.openFileLink({ project: path, path: destination, groupId, location: menu.location });
        }}
        openSystem={async (reveal) => {
          close();
          try {
            await AppService.openProjectItem(path, destination, reveal);
          } catch (e) {
            actions.notifyToast(e instanceof Error ? e.message : String(e));
          }
        }}
      />
    );
  }
  return null;
}
