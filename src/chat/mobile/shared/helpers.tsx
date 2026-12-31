import { useRef, useState } from 'react';
import type { FileChange } from '../../../mygo';
import { message } from '../connection/client';
import { Notice } from './ui';
export function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  async function run(action: () => Promise<unknown>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(message(e));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { busy, run, error, setError, notice: <Notice text={error} clear={() => setError('')} /> };
}
export const basename = (path: string) => path.split(/[/\\]/).filter(Boolean).at(-1) || path;
// Mirror the host's discard plan for unstaged files in both the review and the editor.
export const goesToTrash = (file: FileChange) => ['untracked', 'added', 'copied', 'renamed'].includes(file.status);
export const when = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
