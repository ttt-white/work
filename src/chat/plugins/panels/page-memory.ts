import type { JSONValue } from '../../../../packages/plugin-sdk/src/sdk';
import type { PluginSnapshot } from '../../../mygo';
import { getPlugins } from '../client';
import { panelFrame, resolvePluginPage, trustsReact, type PluginPageTarget } from '../model';
import { pageKey } from './page-assets';

export const maxPageState = 128 * 1024;
type Entry = { target: PluginPageTarget; data: string; scroll: number };

function valid(snapshot: PluginSnapshot | null, target: PluginPageTarget) {
  const ext = resolvePluginPage(snapshot, target);
  if (!ext || !snapshot) return false;
  const install = snapshot.installed.find((row) => row.current.manifest.key === target.scope.key);
  if (!install || (ext.manifest.main && !install.running)) return false;
  if (ext.manifest.capabilities.includes('worklog:manage') && !install.worklogSince) return false;
  return panelFrame(ext.item, true) !== 'react' || trustsReact(install);
}

// Only explicit per-page JSON and scroll offsets survive LRU eviction. Never
// inspect arbitrary form fields or write a draft to disk on the user's behalf.
export class PageMemory {
  private readonly entries = new Map<string, Entry>();
  prune(snapshot: PluginSnapshot | null) {
    for (const [key, entry] of this.entries) if (!valid(snapshot, entry.target)) this.entries.delete(key);
  }
  forPage(target: PluginPageTarget) {
    const key = pageKey(target);
    const read = () => this.entries.get(key);
    const write = (data: string, scroll: number) => {
      if (!valid(getPlugins(), target)) return;
      this.entries.delete(key);
      if (data === 'null' && !scroll) return;
      this.entries.set(key, { target, data, scroll });
      if (this.entries.size > 16) this.entries.delete(this.entries.keys().next().value!);
    };
    const setSerialized = (data: string) => {
      if (!data || data.length > maxPageState) throw new Error('菜单临时状态过大');
      write(data, read()?.scroll ?? 0);
    };
    const getSerialized = () => read()?.data ?? 'null';
    return {
      key,
      touch: () => {
        const entry = read();
        if (!entry) return;
        this.entries.delete(key);
        this.entries.set(key, entry);
      },
      getSerialized,
      get: (): JSONValue => JSON.parse(getSerialized()),
      setSerialized,
      set: (value: JSONValue) => setSerialized(JSON.stringify(value)),
      getScroll: () => read()?.scroll ?? 0,
      setScroll: (scroll: number) => {
        if (Number.isFinite(scroll) && scroll >= 0 && scroll !== (read()?.scroll ?? 0)) write(read()?.data ?? 'null', scroll);
      },
    };
  }
}
export type PageState = ReturnType<PageMemory['forPage']>;
