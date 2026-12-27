export type TabCloseFacts = {
  kind: 'chat' | 'file' | 'terminal';
  pinned: boolean;
  saving?: boolean;
  dirty?: boolean;
  running?: boolean;
  queued?: boolean;
};

export type TabCloseBlock = 'running-chat' | 'saving-file' | 'dirty-file' | 'pinned-confirm' | null;

export function tabCloseBlock(
  tab: TabCloseFacts,
  options: { confirmPinned: boolean; bypassPinnedConfirm?: boolean; discardFile?: boolean },
): TabCloseBlock {
  if (tab.kind === 'chat' && (tab.running || tab.queued)) return 'running-chat';
  if (tab.kind === 'file' && tab.saving) return 'saving-file';
  if (tab.kind === 'file' && tab.dirty && !options.discardFile) return 'dirty-file';
  if (tab.pinned && options.confirmPinned && !options.bypassPinnedConfirm) return 'pinned-confirm';
  return null;
}

export function bulkCloseDecision(tab: TabCloseFacts): 'keep' | 'confirm-dirty' | 'close' {
  if (tab.pinned || (tab.kind === 'file' && tab.saving) || (tab.kind === 'chat' && (tab.running || tab.queued))) return 'keep';
  if (tab.kind === 'file' && tab.dirty) return 'confirm-dirty';
  return 'close';
}
