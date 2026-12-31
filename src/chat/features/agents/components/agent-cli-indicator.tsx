import { useEffect } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { AGENT_ORDER } from '@/chat/data';
import { useShellFields } from '@/chat/store';
import { retryableLazy } from '../../../shared/components/retryable-lazy';

const UpdateDetails = retryableLazy('CLI 更新', () => import('./agent-cli-updates'));

export function AgentCLIUpdates() {
  const { shell } = useShellFields('cliRows', 'cliUpdating', 'agentPrefs');
  const updates = AGENT_ORDER.flatMap((id) => {
    const row = shell.cliRows.find((entry) => entry.agent === id);
    return row?.updateAvailable && shell.agentPrefs.overrides[id].enabled ? [{ id, row }] : [];
  });
  // Load the installer and its actions only after the host reports available updates.
  const available = updates.length > 0;
  useEffect(() => {
    if (available) UpdateDetails.preload();
  }, [available]);
  if (!available) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="plain"
          tooltip
          aria-label={`CLI 更新，${updates.length} 个可用`}
          className="text-muted-foreground hover:bg-foreground/10 hover:text-foreground data-[state=open]:bg-foreground/8 data-[state=open]:text-foreground flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-xs tabular-nums"
        >
          {shell.cliUpdating ? <LoaderCircle className="size-3 animate-spin" /> : <Download className="size-3" />}
          {updates.length}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        collisionPadding={8}
        tone="panel"
        aria-label="CLI 更新"
        className="bg-popover w-[360px] max-w-[calc(100vw-1rem)] space-y-3 p-3.5 text-[13px]"
      >
        <UpdateDetails updates={updates} loadingFallback={<PanelLoading label="CLI 更新" />} />
      </PopoverContent>
    </Popover>
  );
}
