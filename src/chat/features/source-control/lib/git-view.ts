import type { GitView } from './git-review.ts';

export function refLabel(base: string) {
  return base.replace(/^refs\/(heads|remotes)\//, '');
}

export function gitViewTitle(view: GitView): string {
  switch (view.kind) {
    case 'file':
      return `${view.path.split('/').at(-1)} · ${view.staged ? '已暂存' : '更改'}`;
    case 'changes':
      return view.conflicts ? '冲突' : view.staged === undefined ? '所有更改' : view.staged ? '已暂存的更改' : '未暂存的更改';
    case 'branch':
      return view.path?.split('/').at(-1) || `分支差异 · ${refLabel(view.base)}`;
    case 'commit':
      return view.path?.split('/').at(-1) || `提交 · ${view.hash.slice(0, 7)}${view.subject ? ' · ' + view.subject : ''}`;
    case 'compare':
      return (
        (view.path ? view.path.split('/').at(-1) + ' · ' : '比较 · ') + view.base.slice(0, 8) + ' → ' + view.hash.slice(0, 8)
      );
    case 'file-history':
      return (view.directory ? '目录历史 · ' : '文件历史 · ') + view.path.split('/').at(-1);
    case 'graph':
      return 'Git 图';
  }
}

export function gitViewKey(view: GitView) {
  switch (view.kind) {
    case 'file':
      return `${view.staged ? 'index' : 'work'}:${view.path}`;
    case 'changes':
      return `changes:${view.conflicts ? 'conflicts' : view.staged}`;
    case 'branch':
      return `branch:${view.base}:${view.path ?? ''}`;
    case 'commit':
      return `commit:${view.hash}:${view.path ?? ''}`;
    case 'compare':
      return ['compare', view.left, view.base, view.hash, view.common, view.path ?? ''].join(':');
    case 'file-history':
      return ['history', view.hash, view.directory, view.path].join(':');
    case 'graph':
      return 'graph';
  }
}
