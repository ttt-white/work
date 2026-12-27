import * as Select from 'radix-ui/select';
import { Check, ChevronDown } from 'lucide-react';

export function SourceControlSelect({
  value,
  label,
  options,
  onChange,
}: {
  value: string;
  label: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
}) {
  return (
    <Select.Root value={value} onValueChange={onChange}>
      <Select.Trigger
        aria-label={label}
        className="border-input focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 flex h-8 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-2 text-xs outline-none focus-visible:ring-[3px]"
      >
        <Select.Value />
        <Select.Icon asChild>
          <ChevronDown className="text-muted-foreground size-4 opacity-50" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className="work-menu z-[110] max-h-(--radix-select-content-available-height) w-(--radix-select-trigger-width) overflow-y-auto"
        >
          <Select.Viewport>
            {Object.entries(options).map(([id, name]) => (
              <Select.Item
                key={id}
                value={id}
                className="focus:bg-accent relative flex cursor-default items-center rounded-sm py-1.5 pr-8 pl-2 text-xs outline-none"
              >
                <Select.ItemText>{name}</Select.ItemText>
                <Select.ItemIndicator className="absolute right-2">
                  <Check className="size-4" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
