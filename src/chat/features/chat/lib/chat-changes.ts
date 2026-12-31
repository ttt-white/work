import type { ChatChangeRecord } from '@/mygo';

export type ChangeView = 'file' | 'turn';
export type ChangeGroup = {
  key: string;
  records: ChatChangeRecord[];
  added: number;
  removed: number;
};

// The server orders records by turn and insertion, newest first. Keep this
// order within each group, including withdrawn edits and repeated file names.
export function groupChanges(records: readonly ChatChangeRecord[], view: ChangeView) {
  const groups = new Map<string, ChangeGroup>();
  for (const record of records) {
    const key = view === 'file' ? record.path : String(record.turn);
    const group = groups.get(key) ?? { key, records: [], added: 0, removed: 0 };
    group.records.push(record);
    group.added += record.added;
    group.removed += record.removed;
    groups.set(key, group);
  }
  return groups;
}

export type PatchBlock = { kind: 'add' | 'remove' | 'hunk' | 'context'; text: string };
export type PatchSection = { blocks: PatchBlock[]; lines: number };

// Group consecutive lines of the same kind, then virtualize in small sections.
// A 256 KiB patch can contain more than 100,000 alternating +/- lines.
export function patchSections(patch: string) {
  const sections: PatchSection[] = [];
  let section: PatchSection | undefined;
  let hunk = false;
  const headers = patch.includes('\n+++ ') && patch.includes('\n@@');
  for (const line of patch.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (!section || section.lines >= 64) {
      section = { blocks: [], lines: 0 };
      sections.push(section);
    }
    if (line.startsWith('diff --git ')) hunk = false;
    if (line.startsWith('@@')) hunk = true;
    const header = headers && !hunk && (line.startsWith('--- ') || line.startsWith('+++ '));
    const kind =
      header || line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : 'context';
    const last = section.blocks.at(-1);
    if (last?.kind === kind) last.text += line;
    else section.blocks.push({ kind, text: line });
    section.lines++;
  }
  return sections;
}
