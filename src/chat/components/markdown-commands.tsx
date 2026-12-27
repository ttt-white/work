import { retryableDialog } from './retryable-lazy';
import { useEffect, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { fileScopeOf, markdownTemplateName } from '@/chat/lib/workspace-files';
import { useShellFields } from '@/chat/store';
import { AppService } from '@/mygo';

const MarkdownTemplatePicker = retryableDialog('Markdown 模板', () => import('./markdown-template-picker'), ({ close }) => close());
const commandEvent = 'work:markdown-command';
type MarkdownCommand = { action: 'new' | 'open'; groupId: string };
export function requestMarkdown(action: MarkdownCommand['action'], groupId: string) {
  window.dispatchEvent(new CustomEvent<MarkdownCommand>(commandEvent, { detail: { action, groupId } }));
}

export function MarkdownCommands() {
  const { actions, shell } = useShellFields('workspace');
  const { path, branch, detached } = shell.workspace;
  const [picker, setPicker] = useState<{ groupId: string; templates: string[] } | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const handle = async (event: Event) => {
      if (!(event instanceof CustomEvent) || pending.current) return;
      const { action, groupId } = event.detail as MarkdownCommand;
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
    setPicker(null);
    void actions
      .createMarkdown(fileScopeOf(shell.workspace), template, picker.groupId)
      .catch((e) => actions.notifyToast(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        pending.current = false;
      });
  };
  return (
    <MarkdownTemplatePicker templates={picker.templates} choose={choose} close={() => setPicker(null)} />
  );
}
