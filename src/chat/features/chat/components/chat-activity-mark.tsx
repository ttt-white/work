import { LoaderCircle, MessageCircleQuestion } from 'lucide-react';
import { cn } from '@/lib/class-names';

export function ChatActivityMark({ waiting, className }: { waiting: boolean; className?: string }) {
  return waiting ? (
    <MessageCircleQuestion
      aria-label="等待批准"
      className={cn('size-3 shrink-0 text-orange-600 dark:text-orange-500', className)}
    />
  ) : (
    <LoaderCircle
      aria-label="工作中"
      className={cn('size-3 shrink-0 animate-spin text-amber-500 motion-reduce:animate-none', className)}
    />
  );
}
