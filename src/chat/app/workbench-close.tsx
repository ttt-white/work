import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import * as Dialog from '@/chat/ui/dialog-base';
import { useRef, useState } from 'react';
import { ClosePluginTask } from '../plugins/workspace/task-pane';
import { RunningCloseDialog, UnsavedFileDialog } from './editor-close-dialogs';

function BulkTabCloseDialog({ kind }: { kind: 'others' | 'editors' }) {
  const { actions } = useShell();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) actions.resolveBulkTabClose(false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content className="work-dialog fixed top-1/2 left-1/2 z-[101] flex w-[calc(100%-2rem)] max-w-sm -translate-1/2 flex-col gap-4 p-4">
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-sm font-semibold">
              {kind === 'editors' ? '关闭所有编辑器标签页？' : '关闭其他标签页？'}
            </Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">
              固定标签页、运行中和有排队消息的聊天会保留。未保存的文件会逐一询问。
              {kind === 'others' ? '其他终端中的进程会停止。' : null}
            </Dialog.Description>
          </div>
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" size="sm" variant="outline">
                取消
              </Button>
            </Dialog.Close>
            <Button type="button" size="sm" variant="destructive" onClick={() => actions.resolveBulkTabClose(true)}>
              关闭标签页
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PinnedTabCloseDialog({ title }: { title: string }) {
  const { actions } = useShell();
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) actions.cancelClosePinnedTab();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content
          className="work-dialog fixed top-1/2 left-1/2 z-[101] flex w-[calc(100%-2rem)] max-w-sm -translate-1/2 flex-col gap-4 p-4"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            closeRef.current?.focus();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-sm font-semibold">关闭固定标签页？</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">此标签页已固定。确定要关闭吗？</Dialog.Description>
          </div>
          <p className="truncate text-xs font-medium" ref={titleOnOverflow(title)}>
            {title}
          </p>
          <label className="text-muted-foreground flex items-center gap-2 text-xs">
            <Checkbox checked={dontAskAgain} onCheckedChange={(checked) => setDontAskAgain(checked === true)} />
            不再提示关闭固定标签页
          </label>
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" size="sm" variant="outline">
                取消
              </Button>
            </Dialog.Close>
            <Button
              ref={closeRef}
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => actions.confirmClosePinnedTab(dontAskAgain)}
            >
              关闭
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function WorkbenchCloseDialogs() {
  const { shell, actions } = useShell();
  return (
    <>
      {shell.pluginTaskClose && <ClosePluginTask task={shell.pluginTaskClose} key={shell.pluginTaskClose.ref.dispatchId} />}
      {shell.pinnedTabClose ? <PinnedTabCloseDialog key={shell.pinnedTabClose.tabId} title={shell.pinnedTabClose.title} /> : null}
      {shell.runningTabClose ? (
        <RunningCloseDialog
          kind={shell.runningTabClose.kind}
          title={shell.runningTabClose.title}
          resolve={(confirm, skip) => {
            if (shell.runningTabClose) actions.resolveRunningTabClose(shell.runningTabClose, confirm, skip);
          }}
        />
      ) : null}
      {shell.dirtyFileClose ? <UnsavedFileDialog request={shell.dirtyFileClose} resolve={actions.resolveDirtyFileClose} /> : null}
      {shell.bulkTabClose ? <BulkTabCloseDialog kind={shell.bulkTabClose.kind} /> : null}
    </>
  );
}
