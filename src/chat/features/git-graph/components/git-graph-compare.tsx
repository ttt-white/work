import { useCallback, useMemo, useState } from 'react';
import { ArrowLeftRight, FileDiff, Sparkles, X } from 'lucide-react';
import { AppService, type WorkspaceCommit } from '@/mygo';
import { useShell } from '@/chat/store';
import { comparisonView } from '@/chat/features/git-graph/lib/git-graph-tools';
import { analysisNames, type GraphAnalysis } from '@/chat/features/git-graph/lib/git-graph-analysis';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { Button } from '@/chat/ui/button';
import { SearchPicker, type PickerItem } from '@/chat/ui/search-picker';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { GraphFiles, type GraphPreviewLayout } from './git-graph-files';

export type GraphVersion = { hash: string; label?: string };
export type GraphComparison = { left: GraphVersion; right: GraphVersion; common: boolean };
export function comparison(left: string, right: string, common = false): GraphComparison {
  return { left: { hash: left }, right: { hash: right }, common };
}

type Props = {
  root: string;
  groupId: string;
  range: GraphComparison;
  head: string;
  items: WorkspaceCommit[];
  change: (next: GraphComparison) => void;
  close: () => void;
  analyze: (analysis: GraphAnalysis) => void;
  previewLayout: GraphPreviewLayout | undefined;
};
export function GraphCompare({ root, groupId, range, head, items, change, close, analyze, previewLayout }: Props) {
  const { actions } = useShell();
  const { left, right, common } = range;
  const [retry, refresh] = useState(0);
  const refs = useGitRead(
    true,
    useCallback((signal: AbortSignal) => AppService.gitHistoryRefs.with({ signal })(root, ''), [root]),
    retry,
  );
  const load = useCallback(
    (signal: AbortSignal) => AppService.compareGitCommits.with({ signal })(root, left.hash, right.hash, common),
    [root, left.hash, right.hash, common],
  );
  const result = useGitRead(!!left.hash && !!right.hash, load, retry);
  const data = result.value;
  const versions = useMemo(() => {
    const options: PickerItem[] = [];
    const values = new Map<string, GraphVersion>();
    function add(id: string, hash: string, label: string, detail: string) {
      if (!hash || values.has(id)) return;
      options.push({ id, label, detail, keywords: [hash] });
      values.set(id, { hash, label: id === hash ? hash.slice(0, 8) : id });
    }
    if (head) add('HEAD', head, 'HEAD', head.slice(0, 8));
    for (const ref of refs.value ?? [])
      add(
        ref.id,
        ref.revision,
        ref.name,
        (ref.id.startsWith('refs/tags/') ? '标签' : ref.id.startsWith('refs/remotes/') ? '远程' : '分支') +
          ' · ' +
          ref.revision.slice(0, 8),
      );
    for (const item of items) add(item.hash, item.hash, item.hash.slice(0, 8), item.subject);
    for (const obj of [left, right]) add(obj.hash, obj.hash, obj.hash.slice(0, 8), '提交');
    return { options, values };
  }, [refs.value, items, left, right, head]);
  function picker(key: 'left' | 'right') {
    const obj = range[key];
    const id = obj.label && versions.values.get(obj.label)?.hash === obj.hash ? obj.label : obj.hash;
    return (
      <SearchPicker
        label={key === 'left' ? '比较起点' : '比较终点'}
        placeholder="搜索分支、标签或提交"
        empty="没有匹配的版本"
        items={versions.options}
        value={id}
        change={(value) => {
          const next = versions.values.get(value);
          if (next) change({ ...range, [key]: next });
        }}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col" data-graph-comparison="">
      <div className="scrollbar-sleek flex max-h-[55%] shrink-0 flex-col gap-1 overflow-auto border-b p-2 text-xs">
        <div className="flex items-center gap-1">
          <span className="mr-auto font-medium">比较版本</span>
          <Button
            size="xs"
            variant="outline"
            disabled={!data}
            onClick={() => {
              if (data) actions.openGitView(comparisonView(data, common), 'permanent', groupId);
            }}
          >
            <FileDiff />
            打开差异
          </Button>
          <Popover>
            <PopoverTrigger asChild>
              <Button size="icon-xs" variant="ghost-muted" aria-label="分析版本" tooltip disabled={!data}>
                <Sparkles />
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="分析比较版本" align="end" className="flex w-40 flex-col gap-1 p-1">
              {(['summary', 'release', 'branch'] as const).map((kind) => (
                <Button
                  size="toolbar"
                  variant="ghost"
                  key={kind}
                  onClick={() => {
                    if (data) analyze({ kind, hash: data.right, base: data.base });
                  }}
                >
                  {analysisNames[kind]}
                </Button>
              ))}
            </PopoverContent>
          </Popover>
          <Button size="icon-xs" variant="ghost-muted" tooltip aria-label="退出比较" onClick={close}>
            <X />
          </Button>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1">
          {picker('left')}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            tooltip
            aria-label="交换左右版本"
            onClick={() => change({ left: right, right: left, common })}
          >
            <ArrowLeftRight />
          </Button>
          {picker('right')}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant={!common ? 'secondary' : 'ghost-muted'}
            aria-pressed={!common}
            onClick={() => change({ ...range, common: false })}
          >
            直接比较
          </Button>
          <Button
            size="xs"
            variant={common ? 'secondary' : 'ghost-muted'}
            aria-pressed={common}
            disabled={!!data && !data.mergeBase}
            onClick={() => change({ ...range, common: true })}
          >
            从共同祖先比较
          </Button>
        </div>
        {data && (
          <div className="text-muted-foreground text-[11px]" title={data.base + ' → ' + data.right}>
            {!data.mergeBase ? '无共同祖先，已直接比较 · ' : ''}实际起点{' '}
            <code>
              {data.base.slice(0, 8)} → {data.right.slice(0, 8)}
            </code>
          </div>
        )}
        {result.loading && <span role="status">正在比较…</span>}
        {(result.error || refs.error) && (
          <div role="alert" className="text-destructive">
            {result.error ?? refs.error}
            <Button variant="ghost" size="xs" onClick={() => refresh((n) => n + 1)}>
              重试
            </Button>
          </div>
        )}
      </div>
      {data && (
        <GraphFiles
          previewLayout={previewLayout}
          key={data.base + data.right}
          entries={data.entries}
          root={root}
          groupId={groupId}
          view={comparisonView(data, common)}
          base={data.base}
        />
      )}
    </div>
  );
}
