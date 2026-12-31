import { Button } from '@/chat/ui/button';
import { Plug } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { useWorkspacePorts } from '@/chat/features/terminal/lib/use-terminal-ports';
import type { WorkspacePort } from '@/mygo';
import { retryableLazy } from '../../../shared/components/retryable-lazy';

const PortRows = retryableLazy('工作区端口', async () => ({ default: (await import('../../terminal/components/ports-panel')).PortRows }));

export function SidebarPorts({ ports }: { ports: WorkspacePort[] }) {
  const { refresh } = useWorkspacePorts();
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) refresh();
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="plain"
          type="button"
          tooltip
          aria-label={ports.length + ' 个监听端口'}
          className="text-muted-foreground focus-visible:ring-ring pointer-events-auto ml-auto inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded opacity-70 hover:opacity-100 focus-visible:ring-1"
        >
          <Plug className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="工作区端口"
        align="start"
        side="right"
        sideOffset={8}
        collisionPadding={8}
        className="scrollbar-sleek max-h-[min(60vh,360px)] w-[20rem] max-w-[calc(100vw-2rem)] overflow-y-auto p-0 text-xs"
        onContextMenu={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="text-muted-foreground border-border border-b px-3 py-2 font-medium">工作区端口</div>
        <PortRows ports={ports} loadingFallback={<div className="p-2">正在加载端口列表…</div>} />
      </PopoverContent>
    </Popover>
  );
}
