// Only rename keys owned by this workbench. In particular, never replace
// occurrences of the former name in project paths, draft text or device IDs.
const fixedKeys = new Set([
  'chat-shell-preferences',
  'chat-workspace-drafts-v1',
  'chat-workspace-board',
  'chat-terminal-theme',
  'chat-git-diff-preferences',
  'chat-sidebar-project-meta',
  'chat-file-link-preferences',
  'chat-changes-tree',
  'chat-changes-staged-first',
  'chat.diff.file-tree-width',
  'chat.editor.preferences.v1',
  'chat.mention-history.v1',
  'chat:activity-bar',
  'chat:activity-inbox',
  'chat:ai-vault-view:v1',
  'chat:app-rail',
  'chat:app-rail:hidden-panels',
  'chat:automations:delete',
  'chat:conversations:v1',
  'chat:plugin-suggestions',
  'chat:preview-workspace:v1',
  'chat:sidebar-layout:v1',
  'chat:status-items',
  'chat:worktree-details:v1',
  'chat:worktree-visibility:v1',
]);
const prefixes = [
  'chat.explorer.',
  'chat.git-graph.filter:',
  'chat.source-control.',
  'chat:session-draft:v2:',
  'chat:worktree-review-notes:v1:',
];

function renamedKey(key: string) {
  const remote = /^chat:remote:([^:]+):/.exec(key);
  const inner = remote ? key.slice(remote[0].length) : key;
  const scope = remote ? 'work:remote:' + remote[1] + ':' : '';
  if (remote && inner === 'turn-receipts') return scope + inner;
  if (fixedKeys.has(inner) || prefixes.some((prefix) => inner.startsWith(prefix))) return scope + 'work' + inner.slice(4);
  return undefined;
}

export function migrateStorage(storage: Storage) {
  // Snapshot keys before changing their indexes. A full store or a concurrent
  // write must never cause the original revision to be discarded.
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (!key?.startsWith('chat')) continue;
    const next = renamedKey(key);
    if (!next) continue;
    try {
      const value = storage.getItem(key);
      if (value === null) continue;
      const current = storage.getItem(next);
      if (current === null) storage.setItem(next, value);
      // A previous migration may have copied a draft but failed to delete
      // its original. Leaving that copy would resurrect a cleared revision.
      else if (current !== value || !/^(?:chat:remote:[^:]+:)?chat:session-draft:v2:/.test(key)) continue;
      if (storage.getItem(next) === value && storage.getItem(key) === value) storage.removeItem(key);
    } catch {
      // A later startup can retry once storage is available again.
    }
  }
}

if (typeof window !== 'undefined') {
  try {
    migrateStorage(window.localStorage);
  } catch {
    // A restricted WebView may deny even access to localStorage.
  }
}
