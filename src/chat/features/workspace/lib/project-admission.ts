import type { ProjectCandidate } from '../../../../mygo.ts';

export function cloneFolderName(text: string) {
  const url = text.trim();
  if (!url) return '';
  let path = url;
  if (url.includes('://')) {
    try {
      const parsed = new URL(url);
      path = decodeURIComponent(parsed.pathname);
      if (/^(www\.)?github\.com$/i.test(parsed.hostname) && /^https?:$/.test(parsed.protocol))
        path = path.split('/').filter(Boolean).slice(0, 2).join('/');
    } catch {
      return '';
    }
  }
  return (
    path
      .split(/[\\/:]/)
      .filter(Boolean)
      .at(-1)
      ?.replace(/\.git$/i, '') ?? ''
  );
}
export function projectFolderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}
export function projectPreviewPath(parent: string, child: string) {
  const separator = parent.includes('\\') ? '\\' : '/';
  return parent ? parent.replace(/[\\/]+$/, '') + separator + child : '';
}
export function reviewProjects(candidates: ProjectCandidate[]) {
  const first = candidates[0];
  if (candidates.length === 1 && first && !first.git) return { folder: first.path, paths: first.repositories, skipped: 0 };
  const paths = candidates.filter((item) => item.git).map((item) => item.path);
  return { folder: '', paths, skipped: candidates.length - paths.length };
}
