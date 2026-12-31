import { Input } from '@/chat/ui/input';
import { RadioGroup, RadioGroupItem } from '@/chat/ui/radio-group';
import { useId, useRef, useState } from 'react';
import { ArrowRight, GitBranch, Search, X } from 'lucide-react';
import type { Branch } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverAnchor, PopoverContent } from '@/chat/ui/popover';
import { branchOptions, searchBaseBranches } from '@/chat/features/source-control/lib/source-control';
import { pickBranch, type PickedBranch } from '@/chat/features/workspace/lib/worktree-naming';

export function WorkspaceNameField({
  value,
  onChange,
  pick,
  onPick,
  branches,
  disabled,
  onOpen,
}: {
  value: string;
  onChange: (next: string) => void;
  pick: PickedBranch | null;
  onPick: (next: PickedBranch | null) => void;
  branches: Branch[];
  disabled: boolean;
  onOpen?: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const id = useId();
  const query = value.trim();
  const options =
    !open || pick
      ? []
      : query.length > 1
        ? searchBaseBranches(branches, query)
        : branchOptions(
            branches
              .filter((row) => !row.remote || !row.name.endsWith('/HEAD'))
              .filter((row) => row.name.toLowerCase().includes(query.toLowerCase()))
              .slice(0, 20),
          );
  const listId = id + '-branches';
  function choose(ref: string) {
    const next = pickBranch(ref);
    onChange(next.branch);
    onPick(next);
    setOpen(false);
    setIndex(-1);
    requestAnimationFrame(() => selected.current?.focus());
  }
  function clear() {
    onChange('');
    onPick(null);
    requestAnimationFrame(() => input.current?.focus());
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-muted-foreground text-xs font-medium">
        创建自 <span className="text-muted-foreground/70">[可选]</span>
      </label>
      {pick ? (
        <>
          <div
            id={id}
            ref={selected}
            tabIndex={0}
            role="group"
            aria-label="已选分支"
            className="border-input bg-background text-form flex h-8 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 shadow-xs outline-none"
            onKeyDown={(event) => {
              if (
                disabled ||
                event.target !== event.currentTarget ||
                event.nativeEvent.isComposing ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              if (event.key === 'Backspace' || event.key === 'Delete') {
                event.preventDefault();
                clear();
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.closest('form')?.requestSubmit();
              }
            }}
          >
            <GitBranch className="text-muted-foreground size-3.5" />
            <span className="min-w-0 flex-1 truncate font-medium">{pick.ref.replace(/^refs\/(remotes|heads)\//, '')}</span>
            <Button type="button" variant="ghost" size="icon-xs" disabled={disabled} aria-label="清除所选分支" onClick={clear}>
              <X />
            </Button>
          </div>
          <fieldset className="min-w-0 space-y-2 pt-2" disabled={disabled}>
            <legend className="text-muted-foreground pt-3 text-xs font-medium">此工作树的分支</legend>
            <RadioGroup
              aria-label="此工作树的分支"
              name={id + '-reuse'}
              value={String(pick.reuse)}
              disabled={disabled}
              onValueChange={(value) => onPick({ ...pick, reuse: value === 'true', override: '' })}
            >
              {[true, false].map((reuse) => (
                <div
                  key={String(reuse)}
                  data-selected={reuse === pick.reuse}
                  className="border-border data-[selected=true]:bg-accent/50 data-[selected=true]:text-accent-foreground min-w-0 rounded-md border"
                >
                  <label className="flex cursor-pointer items-start gap-2 p-3">
                    <RadioGroupItem value={String(reuse)} className="mt-0.5" aria-label={reuse ? '现有分支' : '新分支'} />
                    <span className="min-w-0 space-y-1">
                      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs font-medium">
                        {reuse ? '现有分支' : '新分支'}
                        {reuse ? <span className="font-mono font-normal break-all">{pick.branch}</span> : null}
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {reuse ? '新提交将进入此分支。' : '创建新的本地分支'}
                      </span>
                    </span>
                  </label>
                  {reuse && pick.reuse && onOpen ? (
                    <div className="px-3 pb-3 pl-9">
                      <Button type="button" variant="outline" size="xs" onClick={onOpen}>
                        打开现有工作区
                        <ArrowRight />
                      </Button>
                    </div>
                  ) : null}
                  {!reuse && !pick.reuse ? (
                    <label className="block space-y-1 px-3 pb-3 pl-9 text-xs font-medium">
                      新分支名称
                      <Input
                        surface="plain"
                        autoFocus
                        autoCapitalize="none"
                        spellCheck={false}
                        className="border-input bg-background text-form mt-1 h-8 w-full rounded-md border px-2.5 font-mono font-normal shadow-xs outline-none"
                        placeholder="自动命名"
                        value={pick.override}
                        onChange={(event) => onPick({ ...pick, override: event.target.value })}
                      />
                    </label>
                  ) : null}
                </div>
              ))}
            </RadioGroup>
          </fieldset>
        </>
      ) : (
        <Popover open={options.length > 0} onOpenChange={setOpen}>
          <PopoverAnchor asChild>
            <div className="relative">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                surface="plain"
                id={id}
                data-workspace-name-input="true"
                ref={input}
                role="combobox"
                aria-expanded={options.length > 0}
                aria-controls={options.length ? listId : undefined}
                aria-activedescendant={options[index] ? listId + '-' + index : undefined}
                aria-autocomplete="list"
                value={value}
                disabled={disabled}
                className="border-input bg-background text-form h-8 w-full rounded-md border pr-2.5 pl-8 shadow-xs outline-none"
                placeholder="输入名称或搜索分支"
                autoComplete="off"
                spellCheck={false}
                onPointerDown={() => setOpen(true)}
                onChange={(event) => {
                  onChange(event.target.value);
                  setOpen(true);
                  setIndex(-1);
                }}
                onBlur={() => {
                  setOpen(false);
                  setIndex(-1);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Escape' && open && options.length) {
                    event.preventDefault();
                    event.stopPropagation();
                    setOpen(false);
                    setIndex(-1);
                  }
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    setOpen(true);
                    const next = options.length
                      ? index < 0
                        ? event.key === 'ArrowDown'
                          ? 0
                          : options.length - 1
                        : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
                      : 0;
                    setIndex(next);
                    requestAnimationFrame(() =>
                      document.getElementById(listId + '-' + next)?.scrollIntoView({ block: 'nearest' }),
                    );
                  }
                  if (event.key === 'Enter' && options[index]) {
                    event.preventDefault();
                    choose(options[index].ref);
                  }
                }}
              />
            </div>
          </PopoverAnchor>
          {options.length > 0 ? (
            <PopoverContent
              data-workspace-branch-options=""
              align="start"
              sideOffset={4}
              collisionPadding={8}
              className="scrollbar-sleek max-h-[min(240px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) overflow-y-auto overscroll-contain p-1"
              role="listbox"
              aria-label="分支"
              id={listId}
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
            >
              {options.map(({ label, ref }, i) => (
                <Button
                  variant="plain"
                  type="button"
                  tabIndex={-1}
                  role="option"
                  key={ref}
                  id={listId + '-' + i}
                  aria-selected={index === i}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => choose(ref)}
                  className="aria-selected:bg-accent hover:bg-accent flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs"
                >
                  <GitBranch className="text-muted-foreground size-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </Button>
              ))}
            </PopoverContent>
          ) : null}
        </Popover>
      )}
    </div>
  );
}
