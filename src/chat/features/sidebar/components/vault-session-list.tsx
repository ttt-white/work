import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { Fragment, useCallback, useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import type { SessionRecord } from '@/mygo';

interface SessionGroup {
  key: string;
  path: string;
  name: string;
  sessions: SessionRecord[];
}
type Row = { key: string; group: SessionGroup } | { key: string; session: SessionRecord };

export function VaultSessionList({
  groups,
  highlighted,
  listRef,
  render,
}: {
  groups: SessionGroup[];
  highlighted: string | undefined;
  listRef: RefObject<HTMLDivElement | null>;
  render: (record: SessionRecord) => ReactNode;
}) {
  const [focus, setFocus] = useState<string>();
  const { items, headers, keys } = useMemo(() => {
    const items: Row[] = [];
    const headers: number[] = [];
    for (const group of groups) {
      if (group.name) {
        headers.push(items.length);
        items.push({ key: 'group:' + group.key, group });
      }
      for (const session of group.sessions) items.push({ key: 'session:' + session.id, session });
    }
    return { items, headers: headers.reverse(), keys: new Map(items.map((row, i) => [row.key, i])) };
  }, [groups]);
  const focused = focus ? keys.get(focus) : undefined;
  const target = highlighted ? keys.get('session:' + highlighted) : undefined;
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      const pinned = headers.find((i) => i <= range.startIndex);
      for (const keep of [pinned, focused]) if (keep !== undefined && !indexes.includes(keep)) indexes.push(keep);
      return indexes.sort((a, b) => a - b);
    },
    [headers, focused],
  );
  const list = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: items.length,
    getScrollElement: () => listRef.current,
    getItemKey: useCallback((i: number) => items[i]!.key, [items]),
    estimateSize: (i) => ('group' in items[i]! ? 28 : 68),
    initialRect: { width: 320, height: 640 },
    scrollPaddingStart: headers.length ? 28 : 0,
    overscan: 8,
    useFlushSync: false,
    rangeExtractor,
  });
  useLayoutEffect(() => {
    if (target !== undefined) list.scrollToIndex(target, { align: 'auto' });
  }, [list, target]);
  const rows = list.getVirtualItems();
  const total = list.getTotalSize();
  const start = list.range?.startIndex ?? 0;
  const pinned = headers.find((i) => i <= start);
  return (
    <div
      data-vault-window=""
      className="relative"
      style={{ minHeight: total }}
      onFocusCapture={(e) => setFocus(e.target.closest<HTMLElement>('[data-vault-key]')?.dataset['vaultKey'])}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(undefined);
      }}
    >
      {rows.map((row, index) => {
        const item = items[row.index]!;
        const previous = rows[index - 1]?.end ?? 0;
        return (
          <Fragment key={item.key}>
            <div aria-hidden style={{ height: Math.max(0, row.start - previous) }} />
            <div
              data-index={row.index}
              data-vault-key={item.key}
              className={row.index === pinned ? 'sticky top-0 z-10' : undefined}
            >
              {'group' in item ? (
                <div className="orca-vault-group-header">
                  <span className="orca-vault-group-name" title={item.group.path}>
                    {item.group.name}
                  </span>
                  <span className="orca-vault-group-count">{item.group.sessions.length}</span>
                </div>
              ) : (
                render(item.session)
              )}
            </div>
          </Fragment>
        );
      })}
      <div aria-hidden style={{ height: Math.max(0, total - (rows.at(-1)?.end ?? 0)) }} />
    </div>
  );
}
