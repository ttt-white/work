import type { FileTabState, WorkbenchNode } from '../../../store';

// A preview opened first can acquire its source later. Prefer an explicit
// pairing when two panes edit separate drafts of the same file.
export function editorSource(root: WorkbenchNode, tab: FileTabState): FileTabState {
  if (tab.markdownMode !== 'preview') return tab;
  let fallback: FileTabState | undefined;
  const find = (node: WorkbenchNode): FileTabState | undefined => {
    if (node.kind === 'split') return find(node.first) ?? find(node.second);
    for (const candidate of node.group.tabs) {
      if (
        candidate.kind !== 'file' ||
        candidate.readOnly ||
        candidate.status !== 'ready' ||
        candidate.projectPath !== tab.projectPath ||
        candidate.path !== tab.path
      )
        continue;
      if (candidate.id === tab.markdownSource) return candidate;
      fallback ??= candidate;
    }
    return undefined;
  };
  return find(root) ?? fallback ?? tab;
}
