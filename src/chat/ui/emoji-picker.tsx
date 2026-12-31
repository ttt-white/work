import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import shortcodes from '@/chat/shared/lib/emojibase-en-shortcodes.json';
import { cn } from '@/lib/class-names';

/** Put in a `@container` that extends 20px past the content: the scrollbar sits in that gutter. */
const PICKER_SCROLL_CLASS =
  'scrollbar-sleek overflow-y-auto pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-1.5rem),transparent)]';

/** Sized from the container, so classic and overlay scrollbars leave the columns in place. */
const PICKER_CONTENT_CLASS = 'w-[calc(100cqw-1.25rem)]';

type EmojiOption = {
  emoji: string;
  normalizedEmoji: string;
  label: string;
  searchText: string;
};

const OVERSCAN_ROWS = 4;
let cachedOptions: readonly EmojiOption[] | null = null;

function stripVariationSelector(value: string): string {
  return value.replaceAll('\ufe0f', '');
}

function emojiSortRank(emoji: string): number {
  const cp = emoji.codePointAt(0) ?? 0;
  // Smileys & Emoticons first, then supplementary emoji blocks, then BMP symbols last.
  if (cp >= 0x1f600 && cp <= 0x1f64f) {
    return 0;
  }
  if (cp >= 0x1f900 && cp <= 0x1faff) {
    return 1;
  }
  if (cp >= 0x1f300 && cp <= 0x1f6ff) {
    return 2;
  }
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) {
    return 4;
  }
  return 3;
}

function withEmojiPresentation(emoji: string): string {
  const cp = emoji.codePointAt(0) ?? 0;
  if (cp < 0x10000 && !emoji.includes('\ufe0f') && !emoji.includes('\u200d')) {
    return `${emoji}\ufe0f`;
  }
  return emoji;
}

function getEmojiOptions(): readonly EmojiOption[] {
  if (cachedOptions) {
    return cachedOptions;
  }
  const options: EmojiOption[] = [];
  for (const [codes, names] of Object.entries(shortcodes)) {
    const aliases = (typeof names === 'string' ? [names] : names).filter((name) => !/_tone\d(?:-\d)?$/.test(name));
    if (!aliases.length) continue;
    const rawEmoji = codes
      .split('-')
      .map((code) => String.fromCodePoint(Number.parseInt(code, 16)))
      .join('');
    const primary = aliases[0] ?? '';
    const emoji = withEmojiPresentation(rawEmoji);
    options.push({
      emoji,
      normalizedEmoji: stripVariationSelector(rawEmoji),
      label: primary.replaceAll('_', ' '),
      searchText: aliases.join(' ').replaceAll('_', ' ').toLowerCase(),
    });
  }
  options.sort((a, b) => emojiSortRank(a.emoji) - emojiSortRank(b.emoji));
  cachedOptions = options;
  return cachedOptions;
}

type EmojiPickerProps = {
  onSelect: (emoji: string) => void;
  searchPlaceholder: string;
  height: number;
  width?: number | string;
  autoFocusSearch?: boolean;
  compact?: boolean;
  /** Nine square cells per row; the scrollbar sits in a 20px gutter the caller provides. */
  roomy?: boolean;
  surface?: 'card' | 'popover' | 'transparent';
  showPreview?: boolean;
  selectedEmoji?: string;
};

export default function EmojiPicker({
  onSelect,
  searchPlaceholder,
  height,
  width = '100%',
  autoFocusSearch = false,
  compact = false,
  roomy = false,
  surface = compact ? 'transparent' : 'card',
  showPreview = false,
  selectedEmoji,
}: EmojiPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [hovered, setHovered] = useState<EmojiOption | null>(null);

  const normalizedSelectedEmoji = selectedEmoji ? stripVariationSelector(selectedEmoji) : '';

  const filtered = useMemo(() => {
    const all = getEmojiOptions();
    const trimmed = query.trim();
    if (!trimmed) {
      return all;
    }
    const normalizedQuery = trimmed.toLowerCase().replaceAll('_', ' ');
    const normalizedEmojiQuery = stripVariationSelector(trimmed);
    return all.filter((option) => option.searchText.includes(normalizedQuery) || option.normalizedEmoji === normalizedEmojiQuery);
  }, [query]);

  const columns = roomy ? 9 : 8;
  const rowCount = Math.ceil(filtered.length / columns);
  const rowHeight = compact && !roomy ? 30 : 36;
  const totalHeight = rowCount * rowHeight;
  const visibleRows = Math.ceil(height / rowHeight);
  const startRow = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS);
  const endRow = Math.min(rowCount, startRow + visibleRows + OVERSCAN_ROWS * 2);

  const selectedOption = normalizedSelectedEmoji
    ? getEmojiOptions().find((option) => option.normalizedEmoji === normalizedSelectedEmoji)
    : undefined;
  const previewEmoji = hovered?.emoji ?? selectedEmoji ?? filtered[0]?.emoji ?? '';
  const previewLabel = hovered?.label ?? selectedOption?.label ?? '';

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden',
        roomy && '@container',
        surface === 'card' && 'bg-card text-card-foreground',
        surface === 'popover' && 'bg-popover text-popover-foreground',
        surface === 'transparent' && 'text-popover-foreground bg-transparent',
      )}
      style={{ height, width }}
    >
      <div className={cn('shrink-0', compact ? 'pb-1.5' : 'p-2 pb-1.5', roomy && 'pr-5 pb-3')}>
        <div className="relative flex items-center">
          <Search className="text-muted-foreground pointer-events-none absolute left-2.5 size-3.5" />
          <Input
            surface="plain"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setScrollTop(0);
            }}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            autoFocus={autoFocusSearch}
            className={cn(
              'border-border bg-input/60 text-foreground placeholder:text-muted-foreground focus:border-ring w-full rounded-md border pr-2.5 pl-8 text-xs transition-colors outline-none',
              compact && !roomy ? 'h-7' : 'h-8',
              roomy && 'dark:bg-input/30 bg-transparent',
            )}
          />
        </div>
      </div>

      <div
        key={query}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className={cn(
          'scrollbar-sleek min-h-0 flex-1 overflow-y-auto',
          compact ? 'px-0' : 'px-1.5',
          roomy && PICKER_SCROLL_CLASS,
        )}
      >
        {filtered.length === 0 ? (
          <div
            role="status"
            className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 px-3 text-center text-xs"
          >
            <Search aria-hidden="true" className="size-5" />
            <span>未找到表情，试试其他关键词</span>
          </div>
        ) : (
          <div className={cn('relative w-full', roomy && PICKER_CONTENT_CLASS)} style={{ height: totalHeight }}>
            {Array.from({ length: Math.max(0, endRow - startRow) }, (_, offset) => {
              const rowIndex = startRow + offset;
              const startIndex = rowIndex * columns;
              const rowItems = filtered.slice(startIndex, startIndex + columns);
              return (
                <div
                  key={rowIndex}
                  className={cn(
                    'absolute top-0 left-0 grid w-full',
                    roomy ? 'grid-cols-[repeat(9,minmax(0,2rem))] content-start justify-between' : 'grid-cols-8',
                  )}
                  style={{
                    height: rowHeight,
                    transform: `translateY(${rowIndex * rowHeight}px)`,
                  }}
                >
                  {rowItems.map((option) => (
                    <Button
                      variant="plain"
                      key={option.emoji}
                      type="button"
                      title={option.label}
                      aria-label={option.label}
                      aria-pressed={normalizedSelectedEmoji !== '' && normalizedSelectedEmoji === option.normalizedEmoji}
                      onClick={() => onSelect(option.emoji)}
                      onMouseEnter={() => setHovered(option)}
                      onFocus={() => setHovered(option)}
                      className={cn(
                        'hover:bg-accent focus-visible:bg-accent flex items-center justify-center rounded-md leading-none transition-colors focus-visible:outline-none',
                        compact && !roomy ? 'text-[18px]' : 'text-[20px]',
                        roomy && 'size-8 max-w-full',
                        normalizedSelectedEmoji !== '' && normalizedSelectedEmoji === option.normalizedEmoji && 'bg-accent',
                      )}
                    >
                      {option.emoji}
                    </Button>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {showPreview ? (
        <div className="border-border text-muted-foreground flex h-9 shrink-0 items-center gap-2 border-t px-2.5 text-xs">
          <span className="text-lg leading-none">{previewEmoji}</span>
          <span className="truncate">{previewLabel}</span>
        </div>
      ) : null}
    </div>
  );
}
