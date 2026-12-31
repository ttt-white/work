import { useEffect, useState } from 'react';
import { LoaderCircle, Plug } from 'lucide-react';
import { useShellFields } from '@/chat/store';
import { useWorkspacePorts } from '@/chat/features/terminal/lib/use-terminal-ports';
import { shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import {
  listenForWorkbenchKeys,
  shortcutCovered,
  terminalOwnsShortcut,
  workbenchShortcutTargetAllows,
} from '@/chat/shared/lib/workbench-shortcuts';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { retryableLazy } from '../../../shared/components/retryable-lazy';

const PortsPanel = retryableLazy('端口列表', async () => ({ default: (await import('./ports-panel')).PortsPanel }));

export function PortsStatusButton({ visible }: { visible: boolean }) {
  const { shell } = useShellFields('settingsOpen', 'orchestration');
  const { count, external, loading, refresh } = useWorkspacePorts();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (open || shell.settingsOpen || shell.orchestration) return;
    const reveal = (event: KeyboardEvent) => {
      if (shortcutAction(event) !== 'show-ports' || terminalOwnsShortcut(event, 'show-ports') || shortcutCovered()) return;
      if (
        !workbenchShortcutTargetAllows(event) &&
        !(
          event.target instanceof Element &&
          event.target.closest('[data-native-chat-prompt-editor], .xterm, .monaco-editor textarea.inputarea')
        )
      )
        return;
      event.preventDefault();
      setOpen(true);
      refresh();
    };
    return listenForWorkbenchKeys(reveal);
  }, [open, shell.settingsOpen, shell.orchestration, refresh]);
  if (!visible && !open) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      {visible ? (
        <PopoverTrigger asChild>
          <Button
            variant="plain"
            type="button"
            shortcut="show-ports"
            tooltip={`端口 — ${count} 个工作区端口${external.length ? ` · ${external.length} 个外部端口` : ''}`}
            data-ports-trigger=""
            className="hover:bg-accent/70 inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5"
            aria-label={`端口，${count} 个工作区端口`}
          >
            {loading ? (
              <LoaderCircle className="text-muted-foreground -mx-0.5 size-3 animate-spin" />
            ) : (
              <Plug className="text-muted-foreground -mx-0.5 size-3" />
            )}
            <span className="text-muted-foreground text-[11px] font-medium tabular-nums">{count}</span>
          </Button>
        </PopoverTrigger>
      ) : (
        <PopoverAnchor className="absolute right-2 bottom-0" />
      )}
      <PopoverContent
        data-ports-panel=""
        aria-label="端口"
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="bg-popover flex max-h-(--radix-popover-content-available-height) w-[24rem] max-w-[calc(100vw-2rem)] flex-col p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <PortsPanel
          close={() => setOpen(false)}
          expanded={expanded}
          toggle={() => setExpanded((value) => !value)}
          loadingFallback={<span className="p-3 text-xs">正在加载端口列表…</span>}
        />
      </PopoverContent>
    </Popover>
  );
}
