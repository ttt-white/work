import { useSyncExternalStore } from 'react';
import type { BlameCommit } from '@/mygo';
import { useSidebarPreferences } from '../shared/lib/use-sidebar-preferences';

export const statusItemLabels = {
  usage: '智能体用量',
  workspace: '当前工作区',
  awake: '防止休眠',
  blame: 'Git Blame',
  orchestration:'编排',
  resources: '资源使用情况',
  ports: '端口',
  theme: '主题',
  cliUpdates: 'CLI 更新',
} as const;
export type StatusItem = keyof typeof statusItemLabels;
export const statusItems = Object.keys(statusItemLabels) as StatusItem[];
function parseItems(raw: unknown) {
  const saved = raw as Partial<Record<StatusItem, boolean>> | null;
  return Object.fromEntries(statusItems.map((id) => [id, saved?.[id] !== false])) as Record<StatusItem, boolean>;
}
export function useStatusItems() {
  return useSidebarPreferences('work:status-items', parseItems);
}

type Attribution = { owner: string; tabId: string; commit: BlameCommit | null; stale: boolean };
const listeners = new Set<() => void>();
let current: Attribution | undefined;
const snapshot = () => current;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useLineAttribution() {
  return useSyncExternalStore(subscribe, snapshot);
}
export function publishLine(owner: string, tabId: string, commit?: BlameCommit | null, stale = false) {
  if (commit === undefined && current?.owner !== owner) return;
  if (current?.owner === owner && current.commit === commit && current.stale === stale) return;
  current = stale && current ? { ...current, stale: true } : commit === undefined ? undefined : { owner, tabId, commit, stale };
  listeners.forEach((update) => update());
}
