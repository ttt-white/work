import definitions from '../../../../../internal/backend/assets/data/agent_installations.json' with { type: 'json' };
import type { AgentId } from '../../../types.ts';
import { hostOS, hostStorageKey } from '../../../shared/lib/remote-window.ts';

export type InstallPlatform = 'darwin' | 'windows' | 'linux';
export interface InstallMethod {
  id: string;
  label: string;
  platforms: string[];
  command: string;
  updateCommand: string;
  shell: string;
  note: string;
}
const setups = definitions as Record<string, { docs: string; note: string; methods: InstallMethod[] }>;
export function installationFor(agent: AgentId) {
  return setups[agent];
}
export function installMethods(agent: AgentId, platform: InstallPlatform) {
  return (setups[agent]?.methods ?? []).filter((method) => method.platforms.includes(platform));
}
export function preferredInstallMethod(agent: AgentId, platform: InstallPlatform, saved = '', installed = '') {
  const methods = installMethods(agent, platform);
  return (
    methods.find((m) => m.id === saved) ??
    methods.find((m) => m.id === installed || (installed === 'native' && m.id.startsWith('script'))) ??
    methods[0]
  );
}
const storageKey = () => hostStorageKey('work:agent-install-methods:v1');
export function savedInstallMethods(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey()) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}
export function saveInstallMethod(agent: AgentId, platform: InstallPlatform, method: string) {
  const next = { ...savedInstallMethods(), [agent + ':' + platform]: method };
  try {
    localStorage.setItem(storageKey(), JSON.stringify(next));
  } catch {
    // The mounted panel keeps the selection in memory.
  }
  return next;
}
export function defaultInstallMethod(agent: AgentId) {
  return preferredInstallMethod(agent, hostOS, savedInstallMethods()[agent + ':' + hostOS]);
}
export const INSTALL_METHOD_LABELS: Record<string, string> = {
  brew: 'Homebrew',
  npm: 'npm',
  bun: 'Bun',
  pnpm: 'pnpm',
  yarn: 'Yarn',
  volta: 'Volta',
  native: '官方脚本 / 原生安装',
  winget: 'WinGet',
  bundled: '应用内置',
  unknown: '自定义安装',
};
