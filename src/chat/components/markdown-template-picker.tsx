import { FileText } from 'lucide-react';
import * as Dialog from 'radix-ui/dialog';
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from '@/chat/ui/command';
import { markdownTemplateName } from '@/chat/lib/workspace-files';

export default function MarkdownTemplatePicker({
  templates,
  choose,
  close,
}: {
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
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content className="work-dialog fixed top-1/2 left-1/2 z-[101] w-[520px] max-w-[calc(100%-2rem)] -translate-1/2 overflow-hidden">
          <Dialog.Title className="sr-only">新建 Markdown</Dialog.Title>
          <Dialog.Description className="sr-only">选择 Markdown 模板。</Dialog.Description>
          <Command loop>
            <CommandInput autoFocus aria-label="搜索模板" placeholder="搜索模板…" />
            <CommandList>
              <CommandEmpty>没有匹配的模板。</CommandEmpty>
              <CommandGroup heading="新建文档">{item('')}</CommandGroup>
              <CommandGroup heading="模板">{templates.map(item)}</CommandGroup>
            </CommandList>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
