import { useRef, useState } from 'react';
import type { ShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import * as Dialog from '@/chat/ui/dialog-base';

export function RunningCloseDialog({
  kind,
  title,
  resolve,
}: {
  kind: 'chat' | 'terminal' | 'notebook' | 'window';
  title?: string;
  resolve: (confirm: boolean, skip: boolean) => void;
}) {
  const [skip, setSkip] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) resolve(false, false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[150] bg-black/35" />
        <Dialog.Content
          data-running-close={kind}
          className="work-dialog fixed top-1/2 left-1/2 z-[151] flex w-[calc(100%-2rem)] max-w-sm -translate-1/2 flex-col gap-4 p-4"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancel.current?.focus();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-sm font-semibold">
              {kind === 'chat'
                ? '停止此聊天并关闭标签页？'
                : kind === 'terminal'
                  ? '停止正在运行的命令？'
                  : kind === 'notebook'
                    ? '停止正在运行的笔记本？'
                    : '停止任务并关闭窗口？'}
            </Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs break-all">
              {title ? '「' + title + '」' : null}
              {kind === 'chat'
                ? '关闭后，智能体会停止生成，排队消息不会发出。'
                : kind === 'terminal'
                  ? '关闭后，此终端中的进程会被终止。'
                  : kind === 'notebook'
                    ? '关闭内核会停止执行并清除内存中的变量，已保存的输出不受影响。'
                    : '关闭后，此窗口中的聊天、终端和笔记本都会停止，排队消息不会发出。'}
            </Dialog.Description>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <label className="text-muted-foreground mr-auto flex items-center gap-2 text-xs">
              <Checkbox checked={skip} onCheckedChange={(checked) => setSkip(checked === true)} />
              不再询问
            </label>
            <Dialog.Close asChild>
              <Button ref={cancel} type="button" size="sm" variant="outline">
                取消
              </Button>
            </Dialog.Close>
            <Button type="button" size="sm" variant="destructive" onClick={() => resolve(true, skip)}>
              停止并关闭
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Prompt = { title: string; saving: boolean; error: string; hasNext: boolean };
export function UnsavedFileDialog({
  request,
  resolve,
  intent = 'tab',
}: {
  request: Prompt;
  resolve: ShellActions['resolveDirtyFileClose'];
  intent?: 'window' | 'quit' | 'tab';
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) resolve('cancel');
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[150] bg-black/35" />
        <Dialog.Content
          data-editor-close={intent}
          className="work-dialog fixed top-1/2 left-1/2 z-[151] flex w-[calc(100%-2rem)] max-w-sm -translate-1/2 flex-col gap-4 p-4"
        >
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-sm font-semibold">
              {intent === 'quit' ? '退出前要保存更改吗？' : intent === 'window' ? '关闭窗口前要保存更改吗？' : '要保存更改吗？'}
            </Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs break-all">
              「{request.title}」有未保存的更改。关闭前可保存，也可放弃本次编辑。
              {request.hasNext ? ' 取消将停止关闭其余未保存文件。' : null}
            </Dialog.Description>
          </div>
          {request.error ? (
            <p role="alert" className="text-destructive text-xs">
              {request.error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" size="sm" variant="outline" disabled={request.saving}>
                取消
              </Button>
            </Dialog.Close>
            <Button type="button" size="sm" variant="destructive" disabled={request.saving} onClick={() => resolve('discard')}>
              不保存
            </Button>
            <Button type="button" size="sm" disabled={request.saving} onClick={() => resolve('save')}>
              {request.saving ? '保存中…' : request.hasNext ? '保存并继续' : '保存并关闭'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
