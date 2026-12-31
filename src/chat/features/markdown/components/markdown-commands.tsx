import { panePopoverAnchor, type ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { retryableAction } from '../../../shared/components/retryable-lazy';
import { useEffect, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { fileScopeOf, markdownTemplateName } from '@/chat/features/files/lib/workspace-files';
import { useShellFields } from '@/chat/store';
import { AppService } from '@/mygo';

const MarkdownTemplatePicker = retryableAction('Markdown 模板', () => import('./markdown-template-picker'), {
  dismiss: ({ close }) => close(),
  anchor: ({ anchor }) => anchor,
});
const commandEvent = 'work:markdown-command';
type MarkdownCommand = { action: 'new' | 'open'; groupId: string; anchor: ActionPopoverAnchor };
export function requestMarkdown(action: MarkdownCommand['action'], groupId: string, anchor = panePopoverAnchor(groupId)) {
  window.dispatchEvent(new CustomEvent<MarkdownCommand>(commandEvent, { detail: { action, groupId, anchor } }));
}

export function MarkdownCommands() {
  const { actions, shell } = useShellFields('workspace');
  const { path, branch, detached } = shell.workspace;
  const [picker, setPicker] = useState<{ groupId: string; templates: string[]; anchor: ActionPopoverAnchor } | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const handle = async (event: Event) => {
      if (!(event instanceof CustomEvent) || pending.current) return;
      const { action, groupId, anchor: requestedAnchor } = event.detail as MarkdownCommand;
      const anchor = requestedAnchor ?? panePopoverAnchor(groupId);
      if (!isMyGo() || !path) {
        actions.notifyToast('请先在桌面应用中打开项目');
        return;
      }
      pending.current = true;
      try {
        if (action === 'open') {
          const selected = await AppService.chooseMarkdown.with({ signal })(path);
          if (selected && !signal.aborted) actions.openFile(selected, groupId);
          return;
        }
        const templates = await AppService.markdownTemplates.with({ signal })(path);
        if (signal.aborted) return;
        if (!templates.length) await actions.createMarkdown({ path, branch, detached }, '', groupId);
        else
          setPicker({
            groupId,
            anchor,
            templates: templates.sort(
              (a, b) => markdownTemplateName(a).localeCompare(markdownTemplateName(b)) || a.localeCompare(b),
            ),
          });
      } catch (e) {
        if (!signal.aborted) actions.notifyToast(e instanceof Error ? e.message : String(e));
      } finally {
        if (!signal.aborted) pending.current = false;
      }
    };
    window.addEventListener(commandEvent, handle);
    return () => {
      controller.abort();
      pending.current = false;
      window.removeEventListener(commandEvent, handle);
    };
  }, [actions, path, branch, detached]);
  if (!picker) return null;
  const choose = (template: string) => {
    if (pending.current) return;
    pending.current = true;
    setCreating(true);
    setError('');
    void actions
      .createMarkdown(fileScopeOf(shell.workspace), template, picker.groupId)
      .then(() => setPicker(null))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        pending.current = false;
        setCreating(false);
      });
  };
  return (
    <MarkdownTemplatePicker
      anchor={picker.anchor}
      busy={creating}
      error={error}
      templates={picker.templates}
      choose={choose}
      close={() => {
        setPicker(null);
        setError('');
      }}
    />
  );
}
