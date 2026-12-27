import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/class-names';

type SectionProps = {
  title: string;
  group?: 'popular' | 'newest' | 'themes' | 'browse' | undefined;
  layout: 'grid' | 'compact';
  hideTitle?: boolean;
  hint?: ReactNode;
  tools?: ReactNode;
  leading?: ReactNode;
  notice?: ReactNode;
  children: ReactNode;
};

export function MarketSection({ title, group, layout, hideTitle, hint, tools, leading, notice, children }: SectionProps) {
  const id = useId();
  return (
    <section data-plugin-group={group} aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className={hideTitle ? 'sr-only' : 'flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1'}>
        {leading}
        <h3 id={id} className="min-w-0 text-sm font-semibold wrap-anywhere">
          {title}
        </h3>
        {hint && <span className="text-muted-foreground text-xs tabular-nums">{hint}</span>}
        {tools && <div className="ml-auto">{tools}</div>}
      </div>
      {notice}
      <ul
        data-layout={layout}
        className={cn(
          'grid min-w-0 list-none grid-cols-1',
          layout === 'grid'
            ? 'gap-3 @[30rem]/catalog:grid-cols-2 @[46rem]/catalog:grid-cols-3 @[66rem]/catalog:grid-cols-4'
            : 'gap-2 @[42rem]/catalog:grid-cols-2 @[86rem]/catalog:grid-cols-3 [&>li]:min-h-[98px]',
          group === 'popular' && '@max-[42rem]/catalog:[&>li:nth-child(n+7)]:hidden',
          group === 'newest' && '@max-[42rem]/catalog:[&>li:nth-child(n+4)]:hidden',
          group === 'themes' &&
            '@max-[30rem]/catalog:[&>li:nth-child(n+2)]:hidden @max-[46rem]/catalog:[&>li:nth-child(n+3)]:hidden @max-[66rem]/catalog:[&>li:nth-child(n+4)]:hidden',
        )}
      >
        {children}
      </ul>
    </section>
  );
}
