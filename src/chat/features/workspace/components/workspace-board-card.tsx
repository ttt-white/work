import { FolderGit2, GitBranch, Home, Lock, Pin } from 'lucide-react';
import type { BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { Badge } from '@/chat/ui/badge';

export function BoardCardContent({ card, pinned }: { card: BoardCard; pinned: boolean }) {
  return (
    <>
      <span className="flex w-full min-w-0 items-center gap-2">
        <GitBranch className="text-muted-foreground size-3.5" />
        <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium">{card.name}</span>
        {card.primary ? <Home aria-label="主工作树" className="text-muted-foreground size-3" /> : null}
        {card.locked ? <Lock aria-label="已锁定" className="text-muted-foreground size-3" /> : null}
        {pinned ? <Pin aria-label="已固定" className="text-muted-foreground size-3" /> : null}
      </span>
      <span className="text-muted-foreground flex w-full min-w-0 items-center gap-1.5 text-[11px] font-normal">
        <FolderGit2 className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{card.repository.name}</span>
        {card.detached ? <Badge>分离头指针</Badge> : null}
        {card.dirty ? (
          <Badge>
            <span className="size-1 rounded-full bg-current" />
            有更改
          </Badge>
        ) : null}
      </span>
    </>
  );
}
