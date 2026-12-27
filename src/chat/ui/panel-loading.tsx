import { LoaderCircle } from 'lucide-react';

export function PanelLoading({ label }: { label: string }) {
  return (
    <div role="status" className="text-muted-foreground flex flex-1 items-center justify-center gap-2 p-3 text-xs">
      <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 motion-safe:animate-spin" />
      正在加载{label}…
    </div>
  );
}
