import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Columns2, ExternalLink, PanelLeftOpen, Rows2, Space, WrapText } from 'lucide-react';
import { AppService, type FileChange } from '@/mygo';
import { cn } from '@/lib/class-names';
import { useShell, type FileTabState } from '@/chat/store';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { useDiffPreferences, type DiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { GraphFiles } from '../../git-graph/components/git-graph-files';
import { useGraphReviews } from '@/chat/features/git-graph/lib/use-graph-reviews';
import { Checkbox } from '@/chat/ui/checkbox';
import { commitMessageBody, historicalFile, type CompareView,type CommitView } from '@/chat/features/source-control/lib/git-review';
import { diffSectionEstimate, toggleMember } from '@/chat/features/source-control/lib/combined-diff';
import { fileName } from '@/chat/features/files/lib/workspace-files';
import { Button } from '@/chat/ui/button';
import { CombinedDiffTree } from './combined-diff-tree';
import { CommitDiffContent, CommitFileCache } from './commit-diff-content';
import { copyTextToClipboard } from '../../../shared/components/context-menu';
import { ReviewNotesMenu } from './review-notes-menu';

const remembered: { collapsed?: boolean; tree?: boolean } = {};
const histories = new WeakMap<
  FileTabState,
  {
    collapsed: Set<string>;
    viewed: Set<string>;
    deferred: Set<string>;
    heights: Map<string, number>;
    scroll: number;
    active: string;
  }
>();
const rowHeight = 31;
const nothing: FileChange[] = [];
type Props = { tab: FileTabState; groupId: string; view: CommitView|CompareView };

function ModeButton({
  label,
  pressed,
  change,
  children,
}: {
  label: string;
  pressed?: boolean;
  change: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant={pressed ? 'secondary' : 'outline'}
      className="h-auto min-h-6 max-w-full min-w-6 px-1 whitespace-normal has-[>svg]:px-1"
      tooltip
      aria-label={label}
      aria-pressed={pressed}
      onClick={change}
    >
      {children}
      <span className="@max-[412px]/diff-toolbar:hidden">{label}</span>
    </Button>
  );
}
function DiffControls({ options, toggle }: { options: DiffPreferences; toggle: (key: keyof DiffPreferences) => void }) {
  return (
    <>
      <ModeButton label={options.split ? '内联' : '并排'} change={() => toggle('split')}>
        {options.split ? <Rows2 className="size-3.5" /> : <Columns2 className="size-3.5" />}
      </ModeButton>
      <ModeButton label={options.wrap ? '开启换行' : '关闭换行'} pressed={options.wrap} change={() => toggle('wrap')}>
        <WrapText className="size-3.5" />
      </ModeButton>
      <ModeButton
        label={options.whitespace ? '开启空白字符显示' : '关闭空白字符显示'}
        pressed={options.whitespace}
        change={() => toggle('whitespace')}
      >
        <Space className="size-3.5" />
      </ModeButton>
    </>
  );
}
function CommitHeader({ view }: { view: CommitView|CompareView }) {
 if(view.kind==='compare')return <div className="bg-background flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs"><span className="font-medium">{view.common?'从共同祖先比较':'直接比较'}</span><code title={view.left+' → '+view.hash}>{view.left.slice(0,8)} → {view.hash.slice(0,8)}</code>{view.common&&<span className="text-muted-foreground" title={view.base}>实际起点 {view.base.slice(0,8)}</span>}</div>;
  const body = commitMessageBody(view.subject, view.message);
  return (
    <div className="border-border bg-background shrink-0 border-b px-4 py-3" data-commit-header="">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          {view.subject && (
            <div className="text-foreground truncate text-sm font-semibold" ref={titleOnOverflow(view.subject)}>
              {view.subject}
            </div>
          )}
          {body && (
            <div className="scrollbar-sleek text-muted-foreground mt-1 max-h-24 overflow-auto text-xs leading-5 whitespace-pre-wrap">
              {body}
            </div>
          )}
        </div>
        <span className="text-muted-foreground shrink-0 font-mono text-[11px] leading-5">{view.hash.slice(0, 7)}</span>
      </div>
    </div>
  );
}
function Header({ entry, closed, toggle, open }: { entry: FileChange; closed: boolean; toggle: () => void; open: () => void }) {
  const { path, added, removed } = entry;
  const name = fileName(path),
    action = (closed ? '展开 ' : '折叠 ') + name;
  return (
    <div
      data-commit-section-header=""
      className="bg-background hover:bg-accent group @container sticky top-0 z-10 flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-xs transition-colors"
      onClick={toggle}
    >
      <div className="text-muted-foreground flex min-w-0 flex-1 items-center">
        <Button variant="plain"
          type="button"
          tooltip="复制路径"
          className="flex min-w-0 cursor-copy overflow-hidden hover:underline"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            copyTextToClipboard(path);
          }}
        >
          <span className="min-w-0 truncate" dir="rtl">
            <bdi>{path.slice(0, path.length - name.length)}</bdi>
          </span>
          <span className="max-w-full shrink-0 truncate">{name}</span>
        </Button>
        {(added > 0 || removed > 0) && (
          <span
            className="ml-auto shrink-0 pl-2 tabular-nums @max-[210px]:hidden"
            aria-label={`新增 ` + added + ' 行，删除 ' + removed + ' 行'}
          >
            {added > 0 && <span className="text-(--git-decoration-added)">+{added}</span>}
            {added > 0 && removed > 0 && ' '}
            {removed > 0 && <span className="text-(--git-decoration-deleted)">-{removed}</span>}
          </span>
        )}
      </div>
      <div className="text-muted-foreground ml-2 flex shrink-0 items-center gap-1">
        <Button variant="plain"
          type="button"
          className="hover:text-foreground rounded p-0.5 transition-colors"
          tooltip
          aria-label="打开差异"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
        >
          <ExternalLink className="size-3.5" />
        </Button>
        <Button variant="plain"
          type="button"
          className="hover:text-foreground focus-visible:ring-ring rounded p-0.5 transition-colors focus-visible:ring-2"
          tooltip
          aria-label={action}
          aria-expanded={!closed}
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
        >
          <ChevronDown className={cn('size-3.5 transition-transform', closed && '-rotate-90')} />
        </Button>
      </div>
    </div>
  );
}

type LayoutRow = { entry: FileChange; top: number; height: number; closed: boolean };
function findSection(rows: LayoutRow[], offset: number) {
  let start = 0,
    end = rows.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (rows[mid]!.top <= offset) start = mid + 1;
    else end = mid;
  }
  return Math.max(0, start - 1);
}

function Section({
  row,
  options,
  cache,
  measure,
  toggle,
  open,
  viewed,
  deferred,
  load,
}: {
  row: LayoutRow;
  options: DiffPreferences;
  cache: CommitFileCache;
  measure: (path: string, height: number) => void;
  toggle: () => void;
  open: () => void;
  viewed: (path: string) => void;
  deferred: boolean;
  load: () => void;
}) {
  const { entry, closed, height } = row;
  const onSize = useCallback((height: number) => measure(entry.path, height), [measure, entry.path]);
  return (
    <section className="border-border border-b" data-patch-path={entry.path}>
      <Header entry={entry} closed={closed} open={open} toggle={toggle} />
      {!closed && (
        <div style={{ height: height - rowHeight }}>
          {deferred ? (
            <div className="text-muted-foreground flex h-full items-center justify-center gap-3 text-xs">
              此文件的更改较多
              <Button size="xs" variant="outline" onClick={load}>
                加载差异
              </Button>
            </div>
          ) : (
            <CommitDiffContent
              cache={cache}
              path={entry.path}
              oldPath={entry.oldPath}
              measure={onSize}
              onViewed={viewed}
              options={options}
            />
          )}
        </div>
      )}
    </section>
  );
}

function CommitSections({ view, groupId, tab, entries, cache }: Props & { entries: FileChange[]; cache: CommitFileCache }) {
  const { actions } = useShell();
  const [options, toggle] = useDiffPreferences();
  const scroller = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => histories.get(tab));
  const [treeOverride, setShowTree] = useState(remembered.tree);
  const showTree = treeOverride ?? (view.kind==='compare'||options.tree);
  const [collapsed, collapse] = useState(
    () => saved?.collapsed ?? new Set(remembered.collapsed ? entries.map((e) => e.path) : []),
  );
  const [heights, setHeights] = useState(() => saved?.heights ?? new Map<string, number>());
  const [viewed, setViewed] = useState(() => saved?.viewed ?? new Set<string>());
  const [requested, request] = useState(() => saved?.deferred ?? new Set<string>());
  const [viewport, update] = useState({ top: saved?.scroll ?? 0, height: 640 });
  const [jump, navigateTo] = useState<FileChange>();
  const active = jump?.path ?? saved?.active ?? '';
  const destination = useRef<FileChange | undefined>(undefined);
  const layout = useMemo(() => {
    let total = 0;
    const rows = entries.map((entry) => {
      const top = total,
        closed = collapsed.has(entry.path);
      const height = rowHeight + (closed ? 0 : (heights.get(entry.path) ?? diffSectionEstimate(entry)));
      total += height;
      return { entry, top, height, closed };
    });
    return { rows, total };
  }, [entries, collapsed, heights]);
  const previousLayout = useRef(layout);
  const measure = useCallback(
    (path: string, height: number) => setHeights((prev) => (prev.get(path) === height ? prev : new Map(prev).set(path, height))),
    [],
  );
  const markViewed = useCallback(
    (path: string) => setViewed((current) => (current.has(path) ? current : new Set(current).add(path))),
    [],
  );
  const sync = useCallback(() => {
    const host = scroller.current;
    if (!host) return;
    const top = Math.max(0, host.scrollTop),
      height = host.clientHeight;
    update((prev) => (prev.top === top && prev.height === height ? prev : { top, height }));
  }, []);
  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    host.scrollTop = saved?.scroll ?? 0;
    const observer = new ResizeObserver(sync);
    observer.observe(host);
    sync();
    return () => observer.disconnect();
  }, [sync, saved]);
  useLayoutEffect(() => {
    const host = scroller.current;
    if (!host) return;
    const prev = previousLayout.current;
    previousLayout.current = layout;
    if (jump && destination.current === jump) {
      const row = layout.rows.find((r) => r.entry.path === jump.path);
      if (row) host.scrollTop = row.top;
      // The last row may need its measured height before the browser can scroll to it.
      if (!row || row.closed || heights.has(row.entry.path) || host.scrollTop >= row.top - 1) destination.current = undefined;
    } else if (prev !== layout) {
      // File heights arrive asynchronously. Anchor the first visible header
      // instead of jumping when an editor above it reports its real height.
      const i = findSection(prev.rows, viewport.top);
      const old = prev.rows[i],
        next = layout.rows[i];
      if (old && next && old.entry.path === next.entry.path && (old.top !== next.top || old.height !== next.height)) {
        const offset = viewport.top - old.top;
        host.scrollTop = next.top + (offset >= next.height ? 0 : offset);
      }
    }
    sync();
  }, [layout, jump, sync, viewport.top, heights]);
  useLayoutEffect(() => {
    histories.set(tab, { collapsed, heights, viewed, deferred: requested, scroll: viewport.top, active });
  }, [tab, collapsed, heights, viewed, requested, viewport.top, active]);
  const { rows, total } = layout;
  const allCollapsed = rows.every((r) => r.closed);
  const first = findSection(rows, viewport.top - 450);
  const last = findSection(rows, viewport.top + viewport.height + 450);
  const summary = (view.kind==='compare'?view.base.slice(0,8)+' → ':'') + view.hash.slice(0, 8) + ' 中有 ' + entries.length + ' 个已更改文件';
  function tree(value: boolean) {
    remembered.tree = value;
    setShowTree(value);
  }
  function navigate(entry: FileChange) {
    if (collapsed.has(entry.path)) collapse((current) => toggleMember(current, entry.path));
    destination.current = { ...entry };
    navigateTo(destination.current);
  }
  return (
    <>
      <div className="bg-background/50 @container/diff-toolbar shrink-0 border-b">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5 wrap-anywhere">
          <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
            {!showTree && (
              <Button variant="ghost" size="icon-xs" aria-label="显示文件树" onClick={() => tree(true)}>
                <PanelLeftOpen className="size-3.5" />
              </Button>
            )}
            <span className="text-muted-foreground min-w-0 truncate text-xs" ref={titleOnOverflow(summary)}>
              {summary}
            </span>
            {view.kind==='commit'&&<ReviewNotesMenu groupId={groupId} />}
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-1.5 @max-[450px]/diff-toolbar:gap-1">
            <Button
              variant="ghost-muted"
              size="xs"
              className="h-auto min-h-6 max-w-full whitespace-normal"
              onClick={() => {
                remembered.collapsed = !allCollapsed;
                collapse(new Set(allCollapsed ? [] : entries.map((e) => e.path)));
              }}
            >
              {allCollapsed ? '全部展开' : '全部折叠'}
            </Button>
            <DiffControls options={options} toggle={toggle} />
          </div>
        </div>
      </div>
      <CommitHeader view={view} />
      <div className="flex min-h-0 flex-1">
        {view.kind==='compare' ? (showTree && <aside className="flex min-h-0 w-80 max-w-1/2 shrink-0 flex-col border-r"><Button variant="ghost-muted" size="xs" className="self-end" onClick={()=>tree(false)}>折叠文件树</Button><GraphFiles entries={entries} view={view} root={tab.projectPath} groupId={groupId} base={view.base} active={active} navigate={navigate}/></aside>) : <CombinedDiffTree
          visible={showTree}
          root={tab.projectPath}
          entries={entries}
          active={active}
          viewed={viewed}
          navigate={navigate}
          close={() => tree(false)}
        />}
        <div
          ref={scroller}
          data-patch-scroll=""
          className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          onWheelCapture={() => {
            destination.current = undefined;
          }}
          onPointerDownCapture={() => {
            destination.current = undefined;
          }}
          onKeyDownCapture={() => {
            destination.current = undefined;
          }}
          onScroll={sync}
        >
          <div style={{ height: total, paddingTop: rows[first]?.top ?? 0 }}>
            {rows.slice(first, last + 1).map((row) => {
              const { entry } = row;
              return (
                <Section
                  key={entry.path}
                  row={row}
                  cache={cache}
                  options={options}
                  viewed={markViewed}
                  measure={measure}
                  deferred={entry.added + entry.removed > 10000 && !requested.has(entry.path)}
                  load={() => request((prev) => new Set(prev).add(entry.path))}
                  open={() =>
                    actions.openGitView(
                      historicalFile(view,entry),
                      'permanent',
                      groupId,
                    )
                  }
                  toggle={() => collapse((prev) => toggleMember(prev, entry.path))}
                />
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

export function CommitDiffPane(props: Props) {
  const { tab, view, groupId } = props;
  const [options, toggle] = useDiffPreferences();
  const [attempt, retry] = useState(0);
  const load = useCallback(
    async (signal: AbortSignal) => view.kind==='compare'?(await AppService.compareGitCommits.with({signal})(tab.projectPath,view.base,view.hash,false)).entries:AppService.commitFiles.with({ signal })(tab.projectPath, view.hash),
    [tab.projectPath, view],
  );
  const read = useGitRead(!view.path && !view.entries, load, attempt);
  const entries = view.entries ?? read.value ?? nothing;
  const base=view.kind==='compare'?view.base:'';
  const {reviewed,toggle:toggleReview}=useGraphReviews(tab.projectPath,base||view.parent||'',view.hash);
  const cache = useMemo(() => new CommitFileCache(tab.projectPath, view.hash,base), [tab.projectPath, view.hash,base]);
  return (
    <div className="bg-background flex h-full min-h-0 min-w-0 flex-col" data-git-view={view.kind} data-commit-hash={view.hash}>
      {view.path ? (
        <>
          <div className="@container/diff-toolbar flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-xs">
            <Button variant="plain"
              type="button"
              tooltip="复制路径"
              className="text-muted-foreground mr-auto min-w-0 flex-1 cursor-copy truncate text-left hover:underline"
              onClick={() => copyTextToClipboard(view.path!)}
            >
              {view.path} · {base&&base.slice(0,8)+' → '}{view.hash.slice(0, 8)}
            </Button>
            {(base||view.parent!==undefined)&&<label className="flex items-center gap-1"><Checkbox checked={reviewed.has(view.path)} onCheckedChange={()=>toggleReview(view.path!)}/>已审阅</label>}
            {view.kind==='commit'&&<ReviewNotesMenu path={view.path} groupId={groupId} />}
            <DiffControls options={options} toggle={toggle} />
          </div>
          <div className="min-h-0 flex-1">
            <CommitDiffContent cache={cache} path={view.path} oldPath={view.oldPath} options={options} />
          </div>
        </>
      ) : entries.length ? (
        <CommitSections {...props} entries={entries} cache={cache} />
      ) : (
        <>
          <CommitHeader view={view} />
          <div
            className="text-muted-foreground flex flex-1 items-center justify-center gap-2 p-4 text-xs"
            role={read.error ? 'alert' : 'status'}
          >
            {read.error || (read.loading ? '加载差异...' : '没有显示任何变化')}
            {read.error && (
              <Button size="xs" variant="outline" onClick={() => retry((n) => n + 1)}>
                重试
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
