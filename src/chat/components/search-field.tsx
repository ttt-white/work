import { CaseSensitive, ListFilter, Loader2, Regex, Search, WholeWord, X } from 'lucide-react';
import { useId, useState, useSyncExternalStore, type ComponentProps, type KeyboardEvent, type RefObject } from 'react';
import type { WorkspaceTextOptions } from '@/mygo';
import { cn } from '@/lib/class-names';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';

const fieldClass = 'work-search gap-1 pr-1';
const inputClass = 'min-w-0 flex-1 rounded-none py-0 text-xs text-foreground placeholder:text-muted-foreground/75 md:text-xs';
const toggles = [
  ['caseSensitive', '区分大小写', CaseSensitive],
  ['wholeWord', '全词匹配', WholeWord],
  ['useRegex', '使用正则表达式', Regex],
] as const;
const fields = [
  ['includePattern', '包含文件', '例如 *.ts, src/**'],
  ['excludePattern', '排除文件', '例如 *.min.js, dist/**'],
] as const;

function SearchButton({ label, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return <Button variant="muted-field-icon" type="button" size="icon-xs" aria-label={label} {...props} />;
}

// The optional results list publishes its selection to one field. An arrow
// key must not render the tree and the whole list again just to update ARIA.
export function createSearchFeedback() {
  let value = { activeIndex: -1, pending: false };
  let notify: (() => void) | undefined;
  return {
    read: () => value,
    subscribe(listener: () => void) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
    update(activeIndex: number, pending: boolean) {
      if (value.activeIndex === activeIndex && value.pending === pending) return;
      value = { activeIndex, pending };
      notify?.();
    },
  };
}

export function SearchField({
  resultsId,
  autoFocus,
  fileOnly,
  onClose,
  inputRef,
  query,
  options,
  loading,
  feedback,
  edit,
  changeOptions,
  onKeyDown,
}: {
  resultsId: string;
  autoFocus: boolean;
  fileOnly?: boolean;
  onClose?: (() => void) | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  options: WorkspaceTextOptions;
  loading: boolean;
  feedback: ReturnType<typeof createSearchFeedback>;
  edit: (value: string) => void;
  changeOptions: (value: WorkspaceTextOptions) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const filterId = useId();
  const { activeIndex, pending } = useSyncExternalStore(feedback.subscribe, feedback.read);
  const filters = [
    options.includePattern.trim() && `包含：${options.includePattern}`,
    options.excludePattern.trim() && `排除：${options.excludePattern}`,
  ].filter(Boolean);
  const [expanded, setExpanded] = useState(!!filters.length);
  const visible = query || expanded || filters.length || toggles.some(([key]) => options[key]);
  return (
    <div
      className="@container shrink-0 px-2 pt-0.5 pb-1.5"
      data-ignore-file-explorer-keys="true"
      onKeyDown={(event) => {
        if (event.target !== inputRef.current && event.key === 'Escape') onKeyDown(event);
      }}
    >
      <div
        className={cn(
          'group/search @max-[240px]:h-auto @max-[240px]:flex-wrap @max-[240px]:gap-y-0 @max-[240px]:py-0.5',
          fieldClass,
        )}
        data-combined-search-field=""
      >
        {loading || pending ? (
          <Loader2 aria-hidden className="text-muted-foreground size-3 shrink-0 motion-safe:animate-spin" />
        ) : (
          <Search aria-hidden className="text-muted-foreground size-3 shrink-0 opacity-80 forced-colors:opacity-100" />
        )}
        <Input
          ref={inputRef}
          surface="embedded"
          data-file-search-input={fileOnly ? 'true' : undefined}
          data-explorer-query-input={fileOnly ? 'files' : undefined}
          className={cn(inputClass, '@max-[240px]:h-6')}
          type="text"
          autoFocus={autoFocus}
          role="combobox"
          value={query}
          onChange={(event) => edit(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          placeholder="搜索"
          aria-label={fileOnly ? '搜索文件名称' : '搜索工作区文件与会话'}
          aria-expanded={activeIndex >= 0}
          aria-busy={loading || pending}
          aria-autocomplete="list"
          aria-controls={activeIndex >= 0 ? resultsId : undefined}
          aria-activedescendant={activeIndex >= 0 ? `${resultsId}-${activeIndex}` : undefined}
          spellCheck={false}
        />
        <span
          data-search-options=""
          className={cn(
            'flex shrink-0 items-center gap-0.5 @max-[240px]:basis-full @max-[240px]:justify-end',
            !visible &&
              'pointer-events-none opacity-0 group-focus-within/search:pointer-events-auto group-focus-within/search:opacity-100 group-hover/search:pointer-events-auto group-hover/search:opacity-100 @max-[240px]:pointer-events-auto @max-[240px]:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100',
          )}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            const disclosure = event.target instanceof Element && event.target.closest<HTMLElement>('[aria-expanded]');
            if (disclosure && event.currentTarget.contains(disclosure)) disclosure.focus({ preventScroll: true });
          }}
        >
          {query || onClose ? (
            <span className="mr-1 flex @max-[240px]:mr-auto">
              <SearchButton
                label={query ? '清除搜索' : '关闭搜索'}
                onClick={() => {
                  if (!query) return onClose?.();
                  edit('');
                  inputRef.current?.focus();
                }}
              >
                <X className="size-3" />
              </SearchButton>
            </span>
          ) : null}
          {toggles.map(([key, label, Icon]) => (
            <SearchButton
              key={key}
              label={label}
              title={label}
              aria-pressed={options[key]}
              onClick={() => changeOptions({ ...options, [key]: !options[key] })}
            >
              <Icon className="size-3" />
            </SearchButton>
          ))}
          <SearchButton
            label="切换搜索详情"
            data-active={expanded || !!filters.length || undefined}
            title={!expanded && filters.length ? filters.join(' · ') : undefined}
            aria-controls={filterId}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ListFilter className="size-3" />
          </SearchButton>
        </span>
      </div>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        已启用 {filters.length} 项文件筛选
      </span>
      <div id={filterId} hidden={!expanded}>
        {expanded && (
          <div className="text-muted-foreground text-2xs flex flex-col gap-1.5 pt-1.5">
            <p>
              {fileOnly ? '筛选和匹配选项仅用于正文，不影响文件名。' : '筛选和匹配选项仅用于工作区正文，不影响文件名或会话。'}
            </p>
            {fields.map(([key, label, placeholder]) => (
              <label key={key} className="flex flex-col gap-1">
                <span>{label}</span>
                <span className={fieldClass}>
                  <Input
                    type="text"
                    surface="embedded"
                    className={inputClass}
                    data-file-search-input={fileOnly ? 'true' : undefined}
                    value={options[key]}
                    placeholder={placeholder}
                    spellCheck={false}
                    onChange={(event) => changeOptions({ ...options, [key]: event.currentTarget.value })}
                  />
                </span>
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
