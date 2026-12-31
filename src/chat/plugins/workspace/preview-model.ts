import type { PluginSnapshot, WorkspaceDocument } from '../../../mygo.ts';
import { contributionKey, previewAvailability, previewProviders, type Extension } from '../model.ts';

/** Host-only. The caller gets a reference, the renderer only a name and byte ranges. */
export type PreviewFile = {
  name: string;
  path?: string;
  project?: string;
  doc: WorkspaceDocument;
  validate?: (signal: AbortSignal) => Promise<void>;
};
export const maxChunkSize = 1 << 20;
export function validRange(size: number, offset: number, length: number) {
  return (
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset <= size &&
    Number.isSafeInteger(length) &&
    length > 0 &&
    length <= maxChunkSize
  );
}
export const builtinPreview = (kind: string) => ['text', 'excerpt', 'image', 'audio', 'video', 'pdf'].includes(kind);
export function matchesProject(snapshot: PluginSnapshot | null, file: PreviewFile) {
  return !!snapshot && !file.doc.linked && (!file.path || (!!file.project && file.project === snapshot.project));
}
export function previewStatus(snapshot: PluginSnapshot | null, file: PreviewFile) {
  if (builtinPreview(file.doc.kind)) return { status: 'available' } as const;
  return { status: matchesProject(snapshot, file) ? previewAvailability(snapshot, file.name) : 'unsupported' } as const;
}
export const providerKey = (ext: Extension) => contributionKey(ext.manifest, ext.item);
export function rendererChoices(snapshot: PluginSnapshot | null, file: PreviewFile) {
  return matchesProject(snapshot, file) ? previewProviders(snapshot, file.name) : [];
}

export function chooseRenderer(choices: Extension[], builtin: boolean, preference: string | null) {
  const preferred = choices.find((candidate) => providerKey(candidate) === preference);
  if (preferred) return preferred;
  if (builtin) return 'builtin';
  if (choices.length > 1) return 'choose';
  return choices[0] ?? 'unavailable';
}
