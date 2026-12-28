import { Command, CommandGroup, CommandInput, CommandList } from '@/chat/ui/command';
import { cn } from '@/lib/class-names';
import { useRef, type ReactNode } from 'react';

export function WorkspaceMenu({
  label,
  listLabel,
  placeholder,
  defaultValue = '',
  query,
  onQueryChange,
  tallRows,
  notice,
  children,
  footer,
}: {
  label: string;
  listLabel: string;
  placeholder: string;
  defaultValue?: string;
  query?: string;
  onQueryChange?: (query: string) => void;
  tallRows?: boolean;
  notice?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  return (
    <Command
      surface="inline"
      density="workspace"
      label={label}
      loop
      defaultValue={defaultValue}
      shouldFilter={query === undefined}
      onKeyDown={(event) => {
        // cmdk only scrolls on selection changes. The wheel can move the
        // selected item off screen, and the last action stays pinned.
        const list = viewport.current;
        if (!list || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Home') list.scrollTop = 0;
        if (event.key === 'End') list.scrollTop = list.scrollHeight;
      }}
    >
      <CommandInput
        autoFocus
        variant="switcher"
        {...(query === undefined ? {} : { value: query })}
        onValueChange={(value) => {
          onQueryChange?.(value);
          // Wait for cmdk to finish scrolling the previous selection into view.
          queueMicrotask(() => {
            if (viewport.current) viewport.current.scrollTop = 0;
          });
        }}
        placeholder={placeholder}
        aria-label={'搜索' + listLabel}
      />
      {notice}
      <CommandList
        label={listLabel}
        className="flex max-h-none min-h-0 scroll-p-0 flex-col overflow-hidden [&>[cmdk-list-sizer]]:flex [&>[cmdk-list-sizer]]:min-h-0 [&>[cmdk-list-sizer]]:flex-col"
      >
        <div
          ref={viewport}
          data-slot="command-scroll"
          className={cn(
            'scrollbar-sleek my-1 max-h-[min(45vh,18rem)] min-h-0 snap-y snap-proximity overflow-x-hidden overflow-y-auto overscroll-contain [overflow-anchor:none]',
            // overflow-hidden on a group would capture its rows' scroll snap positions.
            '[&_[cmdk-group]]:overflow-clip [&_[cmdk-group]]:px-1.5 [&_[cmdk-group]]:py-0',
            'supports-[height:round(down,1px,1px)]:max-h-[round(down,min(45vh,18rem),var(--row-height))] [&_[cmdk-item]]:h-(--row-height)',
            tallRows ? '[--row-height:3rem]' : '[--row-height:2rem]',
          )}
        >
          {children}
        </div>
        {/* Keep the pinned action inside cmdk's keyboard navigation. */}
        {footer && (
          <CommandGroup forceMount className="shrink-0 border-t p-1.5">
            {footer}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}
