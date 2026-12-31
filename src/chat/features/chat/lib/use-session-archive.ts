import { useEffect, useMemo } from 'react';
import { useShellFields } from '@/chat/store';
import { archiveEntries, archivedIds, archiveKey, changeArchive, resolveArchive } from './session-archive';
import { useSidebarPreferences } from '../../../shared/lib/use-sidebar-preferences';

export function useSessionArchive() {
  const { shell, actions } = useShellFields('sessionIdentities');
  const identities = shell.sessionIdentities;
  const [entries, update] = useSidebarPreferences('work:session-archive:v1', archiveEntries);
  const resolved = useMemo(() => resolveArchive(entries, identities), [entries, identities]);
  const archived = useMemo(() => archivedIds(resolved, identities), [resolved, identities]);
  useEffect(() => {
    if (resolved !== entries) update((current) => resolveArchive(current, identities));
  }, [entries, identities, resolved, update]);

  const setArchived = (id: string, archive: boolean) => {
    const key = archiveKey(id, identities);
    const apply = (resolvedKey = key) => {
      const save = (hide: boolean) => update((current) => changeArchive(current, resolvedKey, hide));
      const saved = save(archive);
      const label = archive ? '会话已归档' : '会话已取消归档';
      actions.notifyToast(saved ? label : label + '，仅本次有效', () => save(!archive));
    };
    if (archive) actions.closeSessionTabs(key, apply);
    else apply();
  };
  return { archived, setArchived };
}
