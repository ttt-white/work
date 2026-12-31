import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible';

export function MarketSection({
  group,
  title,
  count,
  open,
  onOpenChange,
  tools,
  children,
}: {
  group: 'installed' | 'browse';
  title: string;
  count: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Collapsible data-plugin-group={group} open={open} onOpenChange={onOpenChange} className="min-w-0">
      <div className="flex min-h-7 items-center gap-1">
        <CollapsibleTrigger className="group focus-visible:ring-ring flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left text-xs font-semibold outline-none hover:bg-(--work-hover) focus-visible:ring-2 focus-visible:ring-inset">
          <ChevronRight aria-hidden className="text-muted-foreground size-3.5 shrink-0 group-data-[state=open]:rotate-90" />
          {title}
          <span className="bg-muted text-muted-foreground ml-auto min-w-5 rounded-full px-1.5 text-center text-[11px] leading-[18px] font-medium tabular-nums">
            {count.toLocaleString('zh-CN')}
          </span>
        </CollapsibleTrigger>
        {tools}
      </div>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
