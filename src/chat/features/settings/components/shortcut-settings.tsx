import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Ban, Plus, RotateCcw, Search, X } from 'lucide-react';
import {
  bindingError,
  buildBindings,
  conflictingShortcut,
  expandedChords,
  formatShortcut,
  getBindings,
  isIndexShortcut,
  matchesShortcut,
  matchesShortcutSetting,
  savePreferences,
  shortcutIds,
  shortcutKey,
  shortcutParts,
  shortcuts,
  type KeyboardBindings,
  type ShortcutId,
} from '@/chat/shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { localPlugins } from '@/chat/plugins/client';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { ShortcutKeyCombo } from '@/chat/ui/shortcut-key-combo';
import { SystemConfirmation } from '../../../app/system-confirmation';
import { SettingsCard, SettingsRow, SettingsToggle } from './settings-layout';

const filters = { all: '全部', modified: '已修改', unassigned: '未分配', conflicts: '有冲突' };
type Filter = keyof typeof filters;
const ids = shortcutIds.filter((id) => id !== 'open-plugins' || localPlugins());
const groups = [...new Set(ids.map((id) => shortcuts[id].group))];

function ShortcutRow({ id, bindings }: { id: ShortcutId; bindings: KeyboardBindings }) {
  const { label, fixed, defaults } = shortcuts[id];
  const keys = bindings.chords[id];
  const [recording, setRecording] = useState<number | null>(null);
  const [error, setError] = useState('');
  const row = useRef<HTMLDivElement>(null);
  const modified = !!bindings.overrides[id];
  const finish = () => {
    setRecording(null);
    setError('');
  };
  function change(next: string[]) {
    const current = getBindings();
    const overrides = { ...current.overrides };
    if (next.join(' ') === defaults.join(' ')) delete overrides[id];
    else overrides[id] = next;
    const candidate = buildBindings({ overrides, terminalFirst: current.terminalFirst });
    if (candidate.conflicts.has(id)) {
      const used = expandedChords(id, next).find((key) => conflictingShortcut(id, key, current));
      const owner = used && conflictingShortcut(id, used, current);
      setError(
        owner ? formatShortcut(used) + ' 已用于“' + shortcuts[owner].label + '”，请先移除该绑定。' : '组合键与其他快捷键冲突',
      );
      return;
    }
    if (!savePreferences(candidate)) {
      setError('无法保存快捷键，请检查本地存储。');
      return;
    }
    finish();
    const element = row.current;
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        const nextTarget = element?.isConnected
          ? element.querySelector('button')
          : document.querySelector<HTMLInputElement>('[data-shortcut-search]');
        nextTarget?.focus({ preventScroll: true });
      }
    });
  }
  function capture(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (recording !== index) return;
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      finish();
      return;
    }
    const chord = shortcutKey(event.nativeEvent);
    event.stopPropagation();
    event.preventDefault();
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      finish();
      return;
    }
    if (!chord) return;
    const message = bindingError(id, chord);
    if (message) {
      setError(message);
      return;
    }
    if (keys.some((value, i) => i !== index && value === chord)) {
      setError('已为此操作设置了该快捷键');
      return;
    }
    const next = keys.slice();
    next[index] = chord;
    change(next);
  }
  function recorder(index: number) {
    const chord = keys[index];
    const active = recording === index;
    const add = !chord && keys.length > 0;
    const name = (chord ? '修改' : '添加') + '“' + label + '”快捷键';
    const parts = chord ? shortcutParts(isIndexShortcut(id) ? chord + '–9' : chord) : [];
    if (fixed) return <ShortcutKeyCombo keys={parts} size="compact" />;
    return (
      <Button
        type="button"
        aria-pressed={active}
        aria-label={name + (chord ? ' ' + formatShortcut(chord) : '')}
        data-shortcut-recorder=""
        data-shortcut-recorder-active={active ? '' : undefined}
        variant={active ? 'secondary' : 'ghost-muted'}
        size={add && !active ? 'icon-xs' : 'xs'}
        className="aria-pressed:ring-ring/60 aria-pressed:ring-2"
        tooltip={!active && name}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setError('');
          setRecording(index);
        }}
        onBlur={() => {
          if (active) finish();
        }}
        onKeyDown={(event) => capture(event, index)}
      >
        {active ? '请按组合键…' : chord ? <ShortcutKeyCombo keys={parts} size="compact" /> : add ? <Plus /> : '添加快捷键'}
      </Button>
    );
  }
  return (
    <div ref={row} data-shortcut-action={id} className="group/row @container/row space-y-1 px-4 py-2.5">
      <div className="flex items-center justify-between gap-2 @max-[24rem]/row:flex-col @max-[24rem]/row:items-start">
        <div className="min-w-0 text-[13px] font-medium wrap-anywhere">
          {label}
          {modified && <span className="text-muted-foreground ml-2 text-[11px] font-normal">已修改</span>}
          {fixed && <span className="text-muted-foreground ml-2 text-[11px] font-normal">固定</span>}
        </div>
        <div className="flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1 @max-[24rem]/row:justify-start">
          {keys.map((chord, index) => (
            <div key={chord} className="inline-flex items-center gap-0.5">
              {recorder(index)}
              {!fixed && (
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  tooltip="移除此快捷键"
                  aria-label={'移除 ' + formatShortcut(chord)}
                  onClick={() => change(keys.filter((_, i) => i !== index))}
                >
                  <X />
                </Button>
              )}
            </div>
          ))}
          {!fixed && keys.length < 8 && recorder(keys.length)}
          {!fixed && keys.length > 1 && (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              tooltip="停用全部绑定"
              aria-label={'停用“' + label + '”'}
              onClick={() => change([])}
            >
              <Ban />
            </Button>
          )}
          {modified && (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              tooltip="恢复默认快捷键"
              aria-label={'恢复“' + label + '”默认快捷键'}
              onClick={() => change(defaults)}
            >
              <RotateCcw />
            </Button>
          )}
        </div>
      </div>
      {recording !== null && (
        <p role="status" className="text-muted-foreground text-xs">
          {isIndexShortcut(id) ? '按修饰键和数字 1 设置整组快捷键。' : ''}按 Esc 取消录制
        </p>
      )}
      {(error || bindings.conflicts.has(id)) && (
        <p role="alert" className="text-destructive text-xs">
          {error || '与其他快捷键冲突，请更改或移除组合键。'}
        </p>
      )}
    </div>
  );
}

export function ShortcutSettings({ search }: { search: string }) {
  const bindings = useKeyboardBindings();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [failed, setFailed] = useState(false);
  const [resetting, setResetting] = useState(false);
  const modifiedCount = Object.keys(bindings.overrides).length;
  const globalQuery = search && matchesShortcutSetting(search, bindings, localPlugins()) ? search : '';
  const results = ids.filter((id) => matchesShortcut(id, globalQuery, bindings) && matchesShortcut(id, query, bindings));
  const subsets = {
    all: results,
    modified: results.filter((id) => bindings.overrides[id]),
    unassigned: results.filter((id) => !bindings.chords[id].length),
    conflicts: results.filter((id) => bindings.conflicts.has(id)),
  };
  return (
    <div className="@container/shortcuts space-y-5">
      <SettingsCard title="终端">
        <SettingsRow
          title="终端优先"
          description="开启后，终端获得焦点时优先将按键发送给终端，仍可打开设置。"
          control={
            <SettingsToggle
              label="终端优先"
              checked={bindings.terminalFirst}
              onChange={(terminalFirst) => setFailed(!savePreferences({ overrides: bindings.overrides, terminalFirst }))}
            />
          }
        />
      </SettingsCard>
      {failed && (
        <p role="alert" className="text-destructive text-xs">
          无法保存，请检查本地存储。
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <h3 className="text-[13px] font-semibold">工作台快捷键</h3>
          <p className="text-muted-foreground text-xs">点击按键即可修改。更改立即生效并保存在本机。</p>
        </div>
        {modifiedCount > 0 && (
          <Button variant="outline" type="button" size="xs" onClick={() => setResetting(true)}>
            <RotateCcw />
            恢复全部默认快捷键
          </Button>
        )}
      </div>
      {resetting && (
        <SystemConfirmation
          close={() => setResetting(false)}
          request={{
            title: '恢复全部默认快捷键？',
            description:
              '将恢复本机已修改或停用的 ' + modifiedCount + ' 项快捷键，包括当前筛选范围之外的操作。终端优先设置会保留。',
            confirm: '恢复默认',
            run: async () => {
              if (!savePreferences({ overrides: {}, terminalFirst: getBindings().terminalFirst }))
                throw new Error('无法保存，请检查本地存储。');
              setFilter('all');
              setFailed(false);
            },
          }}
        />
      )}
      <div className="grid items-start gap-5 @min-[40rem]/shortcuts:grid-cols-[11rem_minmax(0,1fr)]">
        <div className="bg-background sticky top-0 z-10 space-y-2 pb-1">
          <label className="work-search">
            <Search className="text-muted-foreground size-3.5 shrink-0" />
            <Input
              type="text"
              data-shortcut-search=""
              aria-label="搜索快捷键"
              placeholder="搜索操作或按键"
              value={query}
              surface="embedded"
              maxLength={256}
              className="min-w-0 text-xs md:text-xs"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <Button variant="plain" aria-label="清除快捷键搜索" tooltip onClick={() => setQuery('')}>
                <X className="size-3.5" />
              </Button>
            )}
          </label>
          <div role="group" aria-label="筛选快捷键" className="flex flex-wrap gap-1 @min-[40rem]/shortcuts:flex-col">
            {(Object.keys(filters) as Filter[]).map((key) => (
              <Button
                variant="ghost-muted"
                type="button"
                key={key}
                aria-pressed={key === filter}
                size="sm"
                onClick={() => setFilter(key)}
                className="aria-pressed:bg-accent aria-pressed:text-foreground justify-between"
              >
                {filters[key]}
                <span className="text-muted-foreground text-[11px] tabular-nums">{subsets[key].length}</span>
              </Button>
            ))}
          </div>
        </div>
        <div className="min-w-0 space-y-5">
          {groups.map((group) => {
            const rows = subsets[filter].filter((id) => shortcuts[id].group === group);
            return (
              rows.length > 0 && (
                <SettingsCard key={group} title={group}>
                  {rows.map((id) => (
                    <ShortcutRow key={id} id={id} bindings={bindings} />
                  ))}
                </SettingsCard>
              )
            );
          })}
          {!subsets[filter].length && (
            <div role="status" className="text-muted-foreground py-8 text-center text-sm">
              没有匹配的快捷键
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
