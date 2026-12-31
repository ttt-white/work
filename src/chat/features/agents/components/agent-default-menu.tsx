import { useState, type ReactElement } from 'react';
import { Star } from 'lucide-react';
import * as ContextMenu from '@/chat/ui/context-menu';
import type { AgentId } from '@/chat/types';

export type AgentDefaults = { current: AgentId; set: (id: AgentId) => void };
export function AgentDefaultMenu({
  agent,
  defaults,
  children,
}: {
  agent: AgentId;
  defaults?: AgentDefaults | undefined;
  children: ReactElement;
}) {
  if (!defaults) return children;
  return (
    <EnabledAgentMenu agent={agent} defaults={defaults}>
      {children}
    </EnabledAgentMenu>
  );
}

function EnabledAgentMenu({ agent, defaults, children }: { agent: AgentId; defaults: AgentDefaults; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const current = agent === defaults.current;
  return (
    <ContextMenu.Root onOpenChange={setOpen}>
      <ContextMenu.Trigger asChild data-context-menu-open={open || undefined}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="border-menu-border bg-popover text-popover-foreground shadow-floating z-[70] min-w-40 rounded-xl border p-1.5"
          collisionPadding={8}
          onFocusOutside={(e) => e.preventDefault()}
        >
          <ContextMenu.Item
            className="focus:bg-foreground/10 flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] outline-none select-none data-disabled:opacity-40"
            disabled={current}
            onSelect={() => defaults.set(agent)}
          >
            <Star className="text-muted-foreground size-3.5" />
            {current ? '当前默认值' : '设置为默认值'}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
