import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import {
  Bold,
  Check,
  ChevronRight,
  Ellipsis,
  Heading4,
  Heading5,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Pilcrow,
  Quote,
  Strikethrough,
  Unlink,
} from 'lucide-react';
import { AppService } from '@/mygo';
import { useShell, type FileTabState } from '@/chat/store';
import { fileScopeOf } from '@/chat/features/files/lib/workspace-files';
import { cn } from '@/lib/class-names';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';

const icon =
  'text-muted-foreground hover:bg-accent hover:text-foreground hover:border-border/80 aria-pressed:bg-accent aria-pressed:text-foreground aria-pressed:border-border/80 flex h-7 min-w-7 shrink-0 items-center justify-center rounded-lg border border-transparent px-2 text-xs font-semibold [&_svg]:size-3.5';
const gap = <span className="h-4 w-px shrink-0 bg-(--work-divider)" />;
export function RichMarkdownToolbar({ editor, tab }: { editor: Editor; tab: FileTabState }) {
  const { shell, actions } = useShell();
  const [link, setLink] = useState<string | null>(null);
  const button = (label: string, face: ReactNode, active: boolean, run: () => void) => (
    <Button
      variant="plain"
      type="button"
      className={icon}
      tooltip
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {face}
    </Button>
  );
  const image = async () => {
    const { doc, selection } = editor.state;
    try {
      const name = await AppService.chooseMarkdownImage(fileScopeOf(shell.workspace), tab.path);
      if (!name) return;
      if (editor.isDestroyed || editor.state.doc !== doc || !editor.isEditable) {
        actions.notifyToast('文档已更改，未插入图像');
        return;
      }
      const src = encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29');
      editor.chain().focus().setTextSelection({ from: selection.from, to: selection.to }).setImage({ src }).run();
    } catch (e) {
      actions.notifyToast(e instanceof Error ? e.message : '无法插入图像');
    }
  };
  const apply = (text: string) => {
    const chain = editor.chain().focus().extendMarkRange('link');
    if (!text) chain.unsetLink().run();
    else if (editor.state.selection.empty && !editor.isActive('link'))
      chain.insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href: text } }] }).run();
    else chain.setLink({ href: text }).run();
    setLink(null);
  };
  return (
    <div
      role="toolbar"
      aria-label="Markdown"
      className="scrollbar-sleek flex min-w-0 flex-1 [scrollbar-width:none] items-center gap-1 overflow-x-auto"
    >
      {button('正文', <Pilcrow />, editor.isActive('paragraph'), () => editor.chain().focus().setParagraph().run())}
      {([1, 2, 3] as const).map((level) => (
        <span key={level}>
          {button('标题 ' + level, 'H' + level, editor.isActive('heading', { level }), () =>
            editor.chain().focus().toggleHeading({ level }).run(),
          )}
        </span>
      ))}
      {gap}
      {button('粗体', <Bold />, editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
      {button('斜体', <Italic />, editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
      {button('删除线', <Strikethrough />, editor.isActive('strike'), () => editor.chain().focus().toggleStrike().run())}
      {gap}
      {button('项目符号列表', <List />, editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
      {button('编号列表', <ListOrdered />, editor.isActive('orderedList'), () =>
        editor.chain().focus().toggleOrderedList().run(),
      )}
      {button('清单', <ListTodo />, editor.isActive('taskList'), () => editor.chain().focus().toggleTaskList().run())}
      {gap}
      {button('引用', <Quote />, editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run())}
      <Popover
        open={link !== null}
        onOpenChange={(open) => setLink(open ? String(editor.getAttributes('link')['href'] ?? '') : null)}
      >
        <PopoverTrigger asChild>
          <Button
            variant="plain"
            type="button"
            className={icon}
            onMouseDown={(e) => e.preventDefault()}
            tooltip
            aria-label="关联"
            aria-pressed={editor.isActive('link')}
          >
            <Link2 />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="编辑链接"
          className="flex w-72 items-center gap-1 p-1"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!editor.isDestroyed) editor.view.focus();
          }}
        >
          <form
            className="flex min-w-0 flex-1 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              apply(link?.trim() ?? '');
            }}
          >
            <Input
              surface="plain"
              type="text"
              aria-label="编辑链接"
              placeholder="粘贴或输入链接..."
              value={link ?? ''}
              onChange={(e) => setLink(e.target.value)}
              className="min-w-0 flex-1 px-2 py-1.5 text-xs outline-none"
            />
            <Button variant="plain" type="submit" className={icon} tooltip aria-label="保存">
              <Check />
            </Button>
            {editor.isActive('link') && (
              <Button variant="plain" type="button" tooltip aria-label="删除链接" className={icon} onClick={() => apply('')}>
                <Unlink />
              </Button>
            )}
          </form>
        </PopoverContent>
      </Popover>
      {button('图像', <ImageIcon />, false, () => void image())}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="plain"
            type="button"
            className={cn(icon, 'shrink-0')}
            tooltip
            aria-label="更多块"
            onMouseDown={(e) => e.preventDefault()}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!editor.isDestroyed) editor.view.focus();
          }}
        >
          <DropdownMenuLabel>标题</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => editor.chain().focus().toggleHeading({ level: 4 }).run()}>
            <Heading4 />
            标题 4
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => editor.chain().focus().toggleHeading({ level: 5 }).run()}>
            <Heading5 />
            标题 5
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              const start = editor.state.selection.from;
              editor.commands.insertContentAt(start, {
                type: 'details',
                attrs: { open: true },
                content: [{ type: 'detailsSummary' }, { type: 'detailsContent', content: [{ type: 'paragraph' }] }],
              });
              // Inserting into a paragraph can split it. Resolve the summary
              // from the new document so focus never lands on a node boundary.
              let summary: number | undefined;
              editor.state.doc.nodesBetween(start, Math.min(start + 5, editor.state.doc.content.size), (node, pos) => {
                if (node.type.name === 'detailsSummary' && pos >= start) summary ??= pos + 1;
              });
              if (summary !== undefined) editor.commands.setTextSelection(summary);
              editor.view.focus();
            }}
          >
            <ChevronRight />
            可折叠小节
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
