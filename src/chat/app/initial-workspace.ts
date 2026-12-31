import { isMyGo } from 'mygo-runtime';
import { AppService, type Workspace } from '@/mygo';
import { isRemote } from '../shared/lib/remote-window';

// The local window can ask for its own confirmed selection while React and
// the editor initialize. Never issue a local request from a remote window.
let selection: Promise<Workspace | null> | undefined;
export function primeWorkspace() {
  if (isMyGo() && !isRemote) selection ??= AppService.selectWorkspace('').catch(() => null);
}

export async function initialWorkspace() {
  const request = selection;
  selection = undefined;
  return (request && (await request)) || AppService.selectWorkspace('');
}
