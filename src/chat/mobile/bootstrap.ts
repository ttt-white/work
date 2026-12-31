import { connect, type Client } from './connection/client';
import { observeTransparency } from '../shared/lib/transparency';

observeTransparency();

// Load the worker and the UI concurrently. Keep the invitation in memory
// only, and attach the React listeners once the first render is ready.
let incoming = location.hash ? location.href : '';
if (incoming) history.replaceState(null, '', location.pathname);
let progress = 0;
let notify: ((value: number) => void) | undefined;
let changed: (() => void) | undefined;
let startup: Client | undefined;
try {
  startup = connect(
    (value) => {
      progress = value;
      notify?.(value);
    },
    () => changed?.(),
  );
} catch {
  // The regular connection path below shows the platform diagnostic.
}
function connection(onProgress: (percent: number) => void, onChange: () => void) {
  if (!startup) return connect(onProgress, onChange);
  notify = onProgress;
  changed = onChange;
  const api = startup;
  startup = undefined;
  if (progress) onProgress(progress);
  return api;
}
void import('./main')
  .then(({ mount }) => {
    mount(incoming, connection);
    incoming = '';
  })
  .catch(() => {
    startup?.close();
    const retry = document.createElement('button');
    retry.className = 'action';
    retry.textContent = incoming ? '页面加载失败，点按刷新后请重新扫码' : '页面加载失败，点按重试';
    incoming = '';
    retry.onclick = () => location.reload();
    document.getElementById('root')?.replaceChildren(retry);
  });
