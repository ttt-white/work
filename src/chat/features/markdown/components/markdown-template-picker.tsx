import { FileText } from 'lucide-react';
import { ActionPopover } from '../../../shared/components/action-popover';
import type { ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from '@/chat/ui/command';
import { markdownTemplateName } from '@/chat/features/files/lib/workspace-files';

export default function MarkdownTemplatePicker({
  templates,
  choose,
  close,
  anchor,
  busy,
  error,
}: {
  anchor: ActionPopoverAnchor;
  busy: boolean;
  error: string;
  templates: string[];
  choose: (template: string) => void;
  close: () => void;
}) {
  const item = (template: string) => {
    const name = template ? markdownTemplateName(template) : '空白 Markdown';
    return (
      <CommandItem
        key={template}
        value={template ? name + ' ' + template : 'blank markdown document 空白 Markdown'}
        disabled={busy}
        onSelect={() => choose(template)}
        className="items-start gap-3"
      >
        <FileText className="text-muted-foreground mt-0.5 size-4" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name}</span>
          <span className="text-muted-foreground block truncate text-xs">{template || 'untitled.md'}</span>
        </span>
      </CommandItem>
    );
  };
  return (
    <ActionPopover anchor={anchor} title="新建 Markdown" busy={busy} wide onClose={close} className="p-0">
      <Command loop>
        <CommandInput autoFocus aria-label="搜索模板" placeholder="搜索模板…" />
        <CommandList>
          <CommandEmpty>没有匹配的模板。</CommandEmpty>
          <CommandGroup heading="新建文档">{item('')}</CommandGroup>
          <CommandGroup heading="模板">{templates.map(item)}</CommandGroup>
        </CommandList>
      </Command>
      {error && (
        <p role="alert" className="text-destructive px-3 pb-3">
          {error}
        </p>
      )}
    </ActionPopover>
  );
}
