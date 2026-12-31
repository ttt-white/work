import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppService, type SessionSearchMatch } from '@/mygo';
import { requestNativeChatMessageReveal } from '@/chat/features/chat/lib/message-reveal';
import { searchMessageId } from '@/chat/features/files/lib/search-navigation';
import { useShell, type WorkbenchNode } from '@/chat/store';

function activeTab(node: WorkbenchNode, groupId: string): string | null {
  if (node.kind === 'group') return node.group.id === groupId ? node.group.activeTabId : null;
  return activeTab(node.first, groupId) ?? activeTab(node.second, groupId);
}

type Pending = { controller: AbortController; target: { groupId: string; tabId: string | null } | null };

/** Opening a record can activate an existing tab in a different split. Never
 * infer the destination from whichever tab happens to be first in DOM order. */
export function useSearchReveal() {
  const { shell, actions } = useShell();
  const [error, setError] = useState('');
  const pending = useRef<Pending | null>(null);
  const tabId = activeTab(shell.root, shell.activeGroupId);
  const cancel = useCallback(() => {
    pending.current?.controller.abort();
    pending.current = null;
    setError('');
  }, []);
  useLayoutEffect(() => () => pending.current?.controller.abort(), []);
  useLayoutEffect(() => {
    const run = pending.current;
    const target = run?.target;
    if (
      run &&
      (shell.workspaceBusy ||
        shell.settingsOpen ||
        (target && (target.tabId !== tabId || target.groupId !== shell.activeGroupId)))
    ) {
      run.controller.abort();
    }
  }, [tabId, shell.activeGroupId, shell.workspaceBusy, shell.settingsOpen]);

  const reveal = async (match: SessionSearchMatch) => {
    cancel();
    const run: Pending = { controller: new AbortController(), target: { groupId: shell.activeGroupId, tabId } };
    pending.current = run;
    const { signal } = run.controller;
    const messageId = searchMessageId(match);
    try {
      let record = shell.sessionHistory.find((candidate) => candidate.id === match.id);
      if (messageId && (!record || record.updatedAt !== match.updatedAt)) {
        const records = await AppService.sessionHistoryDepth.with({ signal })(1000);
        if (signal.aborted) return;
        record = records.find((candidate) => candidate.id === match.id);
      }
      if (!record) return setError('找不到该会话，请刷新搜索结果。');
      if (messageId && (record.updatedAt !== match.updatedAt || record.agent !== match.agent)) {
        return setError('会话已变更，请刷新搜索结果。');
      }
      // The activation itself commits synchronously. Allow that transition only.
      run.target = null;
      const target = await actions.openSessionRecord(record, undefined, messageId ? 'search' : 'preview');
      if (signal.aborted || !messageId || !target) return;
      run.target = target;
      const loaded = await target.ready;
      if (signal.aborted) return;
      if (loaded === 'changed') return setError('会话已变更，请刷新搜索结果。');
      if (loaded !== 'ready') return setError('无法读取完整会话，请刷新后重试。');
      // React has committed the detail; wait for transcript layout effects and
      // initial follow-to-bottom before scrolling the focused message into view.
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (signal.aborted) return;
      const pane = document.querySelector(
        `[data-active-group][data-tab-group-id="${CSS.escape(target.groupId)}"] [data-native-chat-pane="${CSS.escape(target.tabId)}"]`,
      );
      if (!pane) return;
      if (!requestNativeChatMessageReveal(pane, messageId, { probe: false, focus: true })) {
        setError('找不到该消息，请刷新搜索结果。');
      }
    } catch {
      if (!signal.aborted) setError('无法读取本地会话，请刷新后重试。');
    } finally {
      if (pending.current === run) pending.current = null;
    }
  };
  return { error, reveal, cancel };
}
