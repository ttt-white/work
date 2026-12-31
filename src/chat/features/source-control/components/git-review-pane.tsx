import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { useDiffNotes } from '@/chat/features/source-control/lib/use-diff-notes';
import { patchRevealSize } from '@/chat/features/source-control/lib/review-notes';
import { NoteEditor, ReviewNoteCard } from './review-note-card';
import { ReviewNotesMenu } from './review-notes-menu';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Copy,
  ExternalLink,
  FileDiff,
  Minus,
  Plus,
  RefreshCw,
  Rows2,
  Space,
  WrapText,
} from 'lucide-react';
import { AppService, type FileChange } from '@/mygo';
import { cn } from '@/lib/class-names';
import { type FileTabState, useShell } from '@/chat/store';
import {
  refLabel,
  fileChangeKey,
  patchRows,
  splitGitPatch,
  type GitView,
  type PatchLine,
  type PatchSection,
} from '@/chat/features/source-control/lib/git-review';
import { Button } from '@/chat/ui/button';
import { copyTextToClipboard } from '../../../shared/components/context-menu';
import { CommitDiffPane } from './combined-commit-diff';
import { GitFileHistoryPane } from './git-file-history-pane';
import { GitGraphPane } from '../../git-graph/components/git-graph-pane';
import { DiffLineCounts } from './right-sidebar-source-control';

import { useDiffPreferences, type DiffPreferences as Preferences } from '@/chat/features/source-control/lib/use-diff-preferences';
function Tool({
  label,
  children,
  onClick,
  pressed,
  disabled,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
}) {
  return (
    <Button
      size="icon-xs"
      variant={pressed ? 'secondary' : 'ghost-muted'}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
function Line({
  line,
  column,
  path,
  notes,
  options,
  onOpen,
}: {
  line: PatchLine | undefined;
  column: 'left' | 'right' | 'full';
  path: string;
  notes?: ReturnType<typeof useDiffNotes>;
  options: Preferences;
  onOpen?: ((line: number) => void) | undefined;
}) {
  if (!line) return <div className="bg-muted/25" />;
  const target = notes?.enabled ? line.after : undefined;
  const range = notes?.range;
  const marked = target && range && target >= (range.startLine ?? range.lineNumber) && target <= range.lineNumber;
  const info = line.kind === 'info' || line.kind === 'header';
  const text = options.whitespace && !info ? line.text.replaceAll(' ', '·').replaceAll('\t', '→   ') : line.text;
  return (
    <div
      className={cn(
        'group/line relative flex min-w-0',
        !!marked && 'bg-primary/10 ring-primary/25 ring-1 ring-inset',
        info && 'bg-muted/50 text-muted-foreground px-3 py-0.5',
        column === 'left' && 'border-border border-r',
        line.kind === 'add' && 'bg-[var(--diff-added-background)]',
        line.kind === 'remove' && 'bg-[var(--diff-removed-background)]',
      )}
      data-diff-line={line.kind}
      data-review-line={target}
    >
      {target && notes && (
        <Button variant="plain"
          type="button"
          shortcut="review-note"
          aria-label="为 AI 添加注释"
          className="bg-primary text-primary-foreground absolute top-0 left-0.5 z-[1] flex size-5 touch-none items-center justify-center rounded-sm opacity-0 shadow-xs transition-opacity group-hover/line:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          {...notes.controls(target)}
        >
          <Plus className="size-3.5" />
        </Button>
      )}
      {!info && (
        <span className="text-muted-foreground inline-flex shrink-0 text-right tabular-nums select-none">
          {column !== 'right' && (
            <span className={cn('w-11 px-1', line.kind === 'remove' && 'bg-[var(--diff-removed-gutter)]')}>{line.before}</span>
          )}
          {column !== 'left' &&
            (onOpen && line.after ? (
              <Button variant="plain"
                type="button"
                tabIndex={-1}
                aria-label={'在文件中打开第 ' + line.after + ' 行'}
                title={path + ':' + line.after}
                className={cn('w-11 px-1 text-right hover:underline', line.kind === 'add' && 'bg-[var(--diff-added-gutter)]')}
                onClick={() => onOpen(line.after!)}
              >
                {line.after}
              </Button>
            ) : (
              <span className="w-11 px-1">{line.after}</span>
            ))}
          <span className="w-4 text-center">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ''}</span>
        </span>
      )}
      <span className={cn('pr-2', options.wrap ? 'min-w-0 wrap-anywhere whitespace-pre-wrap' : 'whitespace-pre')}>
        {text || '\u00a0'}
      </span>
    </div>
  );
}
function PatchBody({
  raw,
  options,
  onOpen,
  path,
  tab,
  reveal,
}: {
  raw: string;
  path: string;
  tab: FileTabState;
  reveal: FileTabState['revealLocation'];
  options: Preferences;
  onOpen: ((line: number) => void) | undefined;
}) {
  const { actions } = useShell();
  const [pageSize, setSize] = useState(1000);
  const requested = useMemo(() => (reveal ? patchRevealSize(raw, reveal.line) : 0), [raw, reveal]);
  const size = Math.max(pageSize, requested);
  const block = useMemo(() => {
    // Paginate very large generated patches before constructing one React node per row.
    let end = -1;
    for (let i = 0; i < size; i++) {
      end = raw.indexOf('\n', end + 1);
      if (end < 0) break;
    }
    const more = end >= 0 && end + 1 < raw.length;
    return { more, rows: patchRows(more ? raw.slice(0, end) : raw, options.split) };
  }, [raw, options.split, size]);
  const notes = useDiffNotes(path, block.rows);
  const { host } = notes;
  useEffect(() => {
    if (!reveal || !host.current) return;
    const root = host.current;
    const frame = requestAnimationFrame(() => {
      if (!root.isConnected) return;
      const note = reveal.noteId
        ? Array.from(root.querySelectorAll<HTMLElement>('[data-review-card]')).find(
            (n) => n.dataset['reviewCard'] === reveal.noteId,
          )
        : null;
      const target = note ?? root.querySelector<HTMLElement>('[data-review-line="' + reveal.line + '"]');
      if (requested > pageSize) setSize(requested);
      actions.finishFileReveal(tab.id, reveal);
      if (!target) {
        if (onOpen) onOpen(reveal.line);
        return;
      }
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
      (note ?? root).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [reveal, tab.id, requested, pageSize, host, actions, onOpen]);
  return (
    <div
      ref={host}
      className="@container overflow-x-auto font-mono text-[12px] leading-5 [tab-size:4]"
      tabIndex={0}
      aria-label="文件差异"
      onKeyDown={notes.keyDown}
      onPointerDown={(e) => notes.record(e.target as Node)}
    >
      <div className={cn('min-w-full', !options.wrap && 'w-max')}>
        {block.rows.map(({ full, left, right }, i) => {
          const line = (full ?? right)?.after;
          const saved = line ? notes.saved.get(line) : undefined;
          const draft = notes.draft?.lineNumber === line ? notes.draft : null;
          return (
            <Fragment key={i}>
              {full ? (
                <Line path={path} line={full} column="full" options={options} onOpen={onOpen} notes={notes} />
              ) : (
                <div className="grid grid-cols-2">
                  <Line path={path} line={left} column="left" options={options} />
                  <Line path={path} line={right} column="right" options={options} onOpen={onOpen} notes={notes} />
                </div>
              )}
              {(saved || draft) && (
                <div
                  className={cn(
                    'sticky left-0 w-[100cqw] space-y-1 pt-1 pr-6 pb-1.5 pl-6',
                    options.split ? '@[540px]:pl-[calc(50cqw+60px)]' : '@[440px]:pl-[104px]',
                  )}
                >
                  {saved?.map((n) => (
                    <ReviewNoteCard key={n.id} note={n} />
                  ))}
                  {draft && <NoteEditor target={{ ...draft, filePath: path, source: 'diff' }} close={notes.close} />}
                </div>
              )}
            </Fragment>
          );
        })}
        {!block.rows.length && <p className="text-muted-foreground px-3 py-2">无文本行更改</p>}
      </div>
      {block.more && (
        <Button className="mx-3 my-2" variant="outline" size="xs" onClick={() => setSize((n) => n + 1000)}>
          显示更多行
        </Button>
      )}
    </div>
  );
}

type SectionSource = { key: string; path: string; change?: FileChange; section?: PatchSection };
function ChangeSection({
  source,
  tab,
  options,
  groupId,
  collapsed,
  toggle,
}: {
  source: SectionSource;
  tab: FileTabState;
  options: Preferences;
  groupId: string;
  collapsed: boolean;
  toggle: () => void;
}) {
  const { actions, shell } = useShell();
  const { workspace } = shell;
  const { change, section, path } = source;
  const node = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (section || visible || !node.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setVisible(true);
      },
      { rootMargin: '400px' },
    );
    observer.observe(node.current);
    return () => observer.disconnect();
  }, [section, visible]);
  const readChange = useCallback(
    async (signal: AbortSignal) => {
      const diff = await AppService.readWorkspaceDiff.with({ signal })(workspace.path, path, !!change?.staged);
      const entry = splitGitPatch(diff.patch, path)[0];
      if (!entry) throw new Error('没有可查看的文件差异');
      return { ...entry, reviewVersion: diff.reviewVersion };
    },
    [workspace.path, path, change?.staged],
  );
  const version = useMemo(() => ({ change, retry }), [change, retry]);
  const loaded = useGitRead(!!change && visible && !collapsed, readChange, version);
  const result = section ?? loaded.value;
  const open = () => actions.openFile(path, groupId);
  const absent =
    result?.deleted ||
    change?.status === 'deleted' ||
    workspace.changes.some((c) => !c.staged && c.status === 'deleted' && c.path === path);
  const canOpen = !absent && (workspace.files.includes(path) || !!change);
  const reviewVersion = collapsed ? change?.reviewVersion : loaded.value?.reviewVersion;
  const canStage =
    change && reviewVersion && change.status !== 'conflicted' && !shell.gitBusy && !shell.workspaceBusy && !shell.workspaceDetailsBusy;
  const counts = result ?? change;
  return (
    <section ref={node} className="border-b border-(--work-divider)" data-patch-path={path}>
      <div className="group bg-background hover:bg-accent sticky top-0 z-10 flex w-full items-center gap-1 px-3 py-1.5 text-left text-xs">
        <Button variant="plain"
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-expanded={!collapsed}
          onClick={toggle}
        >
          <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', collapsed && '-rotate-90')} />
          <span className="truncate" ref={titleOnOverflow(path)}>
            {(change?.oldPath || result?.oldPath) && (change?.oldPath || result?.oldPath) !== path
              ? `${change?.oldPath || result?.oldPath} → `
              : ''}
            {path}
          </span>
          {change && (
            <span className="text-muted-foreground shrink-0 text-[11px]">
              {change.staged ? '已暂存' : change.status === 'conflicted' ? '冲突' : '工作区'}
            </span>
          )}
        </Button>
        {counts && <DiffLineCounts added={counts.added} removed={counts.removed} />}
        <Tool label="复制相对路径" onClick={() => copyTextToClipboard(path)}>
          <Copy />
        </Tool>
        {canOpen && (
          <Tool label="打开文件" onClick={open}>
            <ExternalLink />
          </Tool>
        )}
        {canStage && (
          <Tool label={change.staged ? '取消暂存' : '暂存更改'} onClick={() => void actions.stageChange(path, !change.staged, reviewVersion)}>
            {change.staged ? <Minus /> : <Plus />}
          </Tool>
        )}
      </div>
      {!collapsed &&
        (result ? (
          <PatchBody
            raw={result.raw}
            path={path}
            tab={tab}
            reveal={tab.revealLocation}
            options={options}
            onOpen={canOpen ? (line) => actions.openFile(path, groupId, { line, column: 1 }) : undefined}
          />
        ) : loaded.error ? (
          <div className="text-muted-foreground flex items-center gap-2 px-3 py-2 text-xs" role="alert">
            {loaded.error}
            <Button size="xs" variant="outline" onClick={() => setRetry((n) => n + 1)}>
              重试
            </Button>
          </div>
        ) : (
          <div role="status" className="text-muted-foreground min-h-16 p-3 text-xs">
            正在加载差异…
          </div>
        ))}
    </section>
  );
}

function DiffPane({
  view,
  groupId,
  tab,
}: {
  tab: FileTabState;
  view: Exclude<GitView, { kind: 'graph' | 'commit' | 'compare' | 'file-history' }>;
  groupId: string;
}) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const [options, toggle] = useDiffPreferences();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [generation, setGeneration] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const combined = view.kind === 'branch';
  const readRevision = useCallback(
    async (signal: AbortSignal) => {
      if (view.kind !== 'branch') return [];
      const diff = await AppService.readRevisionDiff.with({ signal })(
        workspace.path,
        view.base,
        '',
        view.path ?? '',
        view.oldPath ?? '',
      );
      return splitGitPatch(diff.patch);
    },
    [view, workspace.path],
  );
  const version = useMemo(() => ({ workspace, generation }), [workspace, generation]);
  const loaded = useGitRead(combined, readRevision, version);
  const sections = useMemo<SectionSource[]>(() => {
    if (view.kind === 'changes' || view.kind === 'file')
      return workspace.changes
        .filter(
          (c) =>
            (view.kind === 'file' ||
              (view.conflicts ? c.status === 'conflicted' : view.staged === undefined || c.status !== 'conflicted')) &&
            (view.staged === undefined || c.staged === view.staged) &&
            (view.kind === 'changes' || c.path === view.path),
        )
        .map((change) => ({ key: fileChangeKey(change), path: change.path, change }));
    return (loaded.value ?? []).map((section, index) => ({ key: `${index}:${section.path}`, path: section.path, section }));
  }, [workspace.changes, loaded.value, view]);
  if (tab.revealLocation && collapsed.size) setCollapsed(new Set());
  const refresh = () => {
    if (combined) setGeneration((n) => n + 1);
    else void actions.refreshWorkspace();
  };
  const move = (direction: 1 | -1) => {
    const host = scroller.current;
    if (!host) return;
    const top = host.getBoundingClientRect().top;
    const nodes = Array.from(host.querySelectorAll<HTMLElement>('[data-patch-path]'));
    const target =
      direction === 1
        ? (nodes.find((e) => e.getBoundingClientRect().top > top + 2) ?? nodes[0])
        : (nodes.reverse().find((e) => e.getBoundingClientRect().top < top - 2) ?? nodes[0]);
    if (target) host.scrollTop += target.getBoundingClientRect().top - top;
  };
  const allCollapsed = sections.length > 0 && sections.every(({ key }) => collapsed.has(key));
  const loading = combined ? loaded.loading : shell.workspaceDetailsBusy;
  return (
    <div className="bg-background flex h-full min-h-0 flex-col" data-git-view={view.kind}>
      <div className="work-pane-tools bg-background flex-wrap border-b border-(--work-divider) py-1">
        <span className="mr-auto flex min-w-0 items-center gap-1.5 truncate">
          <FileDiff className="size-3.5 shrink-0" />
          {sections.length} 项更改
          {view.kind === 'branch' ? ` · ${refLabel(view.base)}…HEAD` : ''}
        </span>
        <ReviewNotesMenu groupId={groupId} path={view.kind === 'changes' ? undefined : view.path} />
        {sections.length > 1 && (
          <>
            <Tool label="上一个文件" onClick={() => move(-1)}>
              <ArrowUp />
            </Tool>
            <Tool label="下一个文件" onClick={() => move(1)}>
              <ArrowDown />
            </Tool>
            <Tool
              label={allCollapsed ? '全部展开' : '全部折叠'}
              onClick={() => setCollapsed(new Set(allCollapsed ? [] : sections.map((s) => s.key)))}
            >
              {allCollapsed ? <ChevronsUpDown /> : <ChevronsDownUp />}
            </Tool>
          </>
        )}
        <Tool label={options.split ? '切换为行内差异' : '切换为并排差异'} onClick={() => toggle('split')}>
          {options.split ? <Rows2 /> : <Columns2 />}
        </Tool>
        <Tool label="显示空白字符" pressed={options.whitespace} onClick={() => toggle('whitespace')}>
          <Space />
        </Tool>
        <Tool label="自动换行" pressed={options.wrap} onClick={() => toggle('wrap')}>
          <WrapText />
        </Tool>
        <Tool label="刷新差异" disabled={loading} onClick={refresh}>
          <RefreshCw className={cn(loading && 'animate-spin')} />
        </Tool>
      </div>
      <div data-patch-scroll="" ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain">
        {loaded.error ? (
          <div role="alert" className="text-muted-foreground flex items-center justify-center p-5 text-xs">
            {loaded.error}
            <Button size="xs" variant="outline" onClick={refresh}>
              重试
            </Button>
          </div>
        ) : !sections.length ? (
          <div role="status" className="text-muted-foreground p-5 text-center text-xs">
            {loading ? '正在读取差异…' : '此范围内没有更改'}
          </div>
        ) : null}
        {sections.map((source) => (
          <ChangeSection
            key={source.key}
            source={source}
            tab={tab}
            groupId={groupId}
            options={options}
            collapsed={collapsed.has(source.key) && !tab.revealLocation}
            toggle={() =>
              setCollapsed((current) => {
                const next = new Set(current);
                if (!next.delete(source.key)) next.add(source.key);
                return next;
              })
            }
          />
        ))}
      </div>
    </div>
  );
}

export function GitReviewPane({ tab, groupId, view }: { tab: FileTabState; groupId: string; view: GitView }) {
  return view.kind === 'graph' ? (
    <GitGraphPane tab={tab} groupId={groupId} />
  ) : view.kind==='file-history'? <GitFileHistoryPane tab={tab} groupId={groupId} view={view}/> : view.kind === 'commit' || view.kind==='compare' ? (
    <CommitDiffPane tab={tab} groupId={groupId} view={view} />
  ) : (
    <DiffPane tab={tab} groupId={groupId} view={view} />
  );
}
