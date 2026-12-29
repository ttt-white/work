// These are display hints only. The native window ID determines the RPC target.
const query = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
export const isRemote = query.has('remote');
export const remoteID = query.get('remote') ?? '';
export const hostName = isRemote ? query.get('hostName') || '远程主机' : '本地主机';
// Window controls follow the viewer. Paths and shell syntax follow the host.
export const windowsDesktop = typeof navigator !== 'undefined' && /^Win/i.test(navigator.platform);
export const hostOS: 'darwin' | 'windows' | 'linux' = isRemote
  ? query.get('hostOS') === 'windows'
    ? 'windows'
    : query.get('hostOS') === 'darwin'
      ? 'darwin'
      : 'linux'
  : windowsDesktop
    ? 'windows'
    : typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
      ? 'darwin'
      : 'linux';
export const windowsHost = hostOS === 'windows';
export const hostStorageKey = (key: string) => (isRemote ? `work:remote:${remoteID}:${key}` : key);
export const platformLabel = (os: string) =>
  os === 'js' ? '手机浏览器' : os === 'darwin' ? 'macOS' : os === 'windows' ? 'Windows' : os === 'linux' ? 'Linux' : os;
export const linkLabel = (via: string) => (via === 'lan' ? '局域网直连' : '加密中继');

// The native client checks again at dispatch. This flag also prevents the
// composer from queuing messages behind a running turn while disconnected.
let disconnected = false;
export function setRemoteOffline(value: boolean) {
  disconnected = value;
}
export function remoteOffline() {
  return isRemote && disconnected;
}
