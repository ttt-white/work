import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Button } from '@/chat/ui/button';
import { useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, MessageSquare, MoreHorizontal, Trash, Trash2 } from 'lucide-react';
import type { GitComparison } from '@/mygo';
import { cn } from '@/lib/class-names';
import { useShell } from '@/chat/store';
import { noteDestination, noteLocation, type ReviewNote } from '@/chat/features/source-control/lib/review-notes';
import { useReviewNotes } from '@/chat/features/source-control/lib/use-review-notes';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/chat/ui/dropdown-menu';

export function NotesMenuItem() {
  const { notes, expand } = useReviewNotes();
  if (!notes.length) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => expand(true)}>
        <MessageSquare className="size-3.5" />
        笔记<span className="text-muted-foreground ml-auto text-[11px] tabular-nums">{notes.length}</span>
      </DropdownMenuItem>
    </>
  );
}
const actionClass =
  'text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-6 items-center justify-center rounded transition-colors';
function Action({
  label,
  onClick,
  children,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <Button
      variant="plain"
      type="button"
      aria-label={label}
      tooltip
      onClick={onClick}
      className={cn(
        'text-muted-foreground inline-flex size-5 shrink-0 items-center justify-center rounded transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0',
        danger ? 'hover:text-destructive' : 'hover:text-foreground',
      )}
    >
      {children}
    </Button>
  );
}
export function NotesShelf({ comparison }: { comparison: GitComparison | null }) {
  const { shell, actions } = useShell();
  const { notes, groups, expanded, expand, clear, remove, copy } = useReviewNotes();
  const [copied, setCopied] = useState<{ id: string }>();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  if (!notes.length) return null;
  function open(note: ReviewNote) {
    if (shell.workspaceBusy) return;
    const view = noteDestination(note, shell.workspace.changes, comparison);
    const location = { line: note.lineNumber, column: 1, noteId: note.id };
    if (view) actions.openGitView(view, 'permanent', undefined, location);
    else actions.openFile(note.filePath, undefined, location);
  }
  async function copyNotes(batch: ReviewNote[], id: string) {
    if (await copy(batch)) setCopied({ id });
  }
  return (
    <div className="border-border scrollbar-sleek max-h-[50%] shrink-0 overflow-y-auto border-b" data-notes-shelf="">
      <div className="flex items-center gap-1 py-1.5 pr-2 pl-3">
        <Button
          variant="plain"
          type="button"
          onClick={() => expand(!expanded)}
          aria-expanded={expanded}
          className="text-muted-foreground hover:text-foreground flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs transition-colors"
        >
          <MessageSquare className="size-3.5 shrink-0" />
          <span>笔记</span>
          <span className="text-[11px] leading-none tabular-nums">{notes.length}</span>
          <ChevronDown className={cn('size-3 shrink-0 transition-transform', !expanded && '-rotate-90')} />
        </Button>
        <div className="ml-1 flex shrink-0 items-center gap-1.5">
          <Button
            variant="plain"
            type="button"
            className={actionClass}
            tooltip
            aria-label="将所有笔记复制到剪贴板"
            onClick={() => void copyNotes(notes, '')}
          >
            {copied?.id === '' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="plain" type="button" className={actionClass} tooltip aria-label="更多笔记动作">
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => clear(notes)}>
                <Trash2 className="size-3.5" />
                清除所有笔记...
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {expanded && (
        <div className="bg-muted/20">
          {Array.from(groups, ([path, list]) => (
            <div key={path} className="px-3 py-1.5">
              <div className="group/row flex items-center gap-1">
                <Button
                  variant="plain"
                  type="button"
                  ref={titleOnOverflow(path)}
                  className="text-muted-foreground hover:text-foreground block min-w-0 flex-1 truncate text-left text-[10px] font-medium"
                  onClick={() => list[0] && open(list[0])}
                >
                  {path}
                </Button>
                <Action danger label={'清除 ' + path + ' 的注释'} onClick={() => clear(list, path)}>
                  <Trash2 className="size-3" />
                </Action>
              </div>
              <ul className="mt-1 space-y-1">
                {list.map((n) => (
                  <li key={n.id} className="group/row hover:bg-accent/40 flex items-center gap-1.5 rounded px-1 py-0.5">
                    <Button
                      variant="plain"
                      type="button"
                      className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left"
                      onClick={() => open(n)}
                      aria-label={'打开第 ' + noteLocation(n) + ' 行上的注释'}
                    >
                      <span className="bg-muted text-muted-foreground shrink-0 rounded px-1 py-0.5 text-[10px] leading-none tabular-nums">
                        {n.startLine ? 'L' + n.startLine + '-' : ''}L{n.lineNumber}
                      </span>
                      <span className="bg-muted/70 text-muted-foreground shrink-0 rounded px-1 py-0.5 text-[10px] leading-none">
                        {n.source === 'markdown' ? 'MD' : '差异'}
                      </span>
                      <span className="text-foreground block min-w-0 flex-1 text-[11px] leading-snug wrap-anywhere whitespace-pre-wrap">
                        {n.body}
                      </span>
                    </Button>
                    <Action label={'复制第 ' + n.lineNumber + ' 行的注释'} onClick={() => void copyNotes([n], n.id)}>
                      {copied?.id === n.id ? <Check className="size-3" /> : <Copy className="size-3" />}
                    </Action>
                    <Action danger label={'删除第 ' + n.lineNumber + ' 行的注释'} onClick={() => remove([n])}>
                      <Trash className="size-3" />
                    </Action>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
