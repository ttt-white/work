import { useEffect, useState } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import { AppService, type GitChangeAction } from '@/mygo';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';

export function GitChangeDialog({ action, close }: { action: GitChangeAction; close: () => void }) {
  const { shell, actions } = useShell();
  const [version, setVersion] = useState('');
  const [error, setError] = useState('');
  const path = shell.workspace.path;
  const { operation, entries } = action;
  const discard = operation === 'discard';
  const trash = entries.some((entry) => ['untracked', 'added', 'copied', 'renamed'].includes(entry.status));
  const title = discard
    ? '放弃更改'
    : operation === 'keep-file'
      ? '保留文件'
      : operation === 'keep-deletion'
        ? '保留删除'
        : '标记为已解决';
  useEffect(() => {
    const controller = new AbortController();
    AppService.reviewGitChanges
      .with({ signal: controller.signal })(path, action)
      .then((key) => {
        if (!controller.signal.aborted) setVersion(key);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      });
    return () => controller.abort();
  }, [path, action]);
  const confirm = async () => {
    if (!version || shell.gitBusy) return;
    const ok = await actions.applyGitChanges(action, version);
    close();
    if (!ok) void actions.refreshWorkspace();
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !shell.gitBusy) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content className="work-dialog fixed top-1/2 left-1/2 z-[101] flex w-[calc(100%-2rem)] max-w-md -translate-1/2 flex-col gap-4 p-4">
          <Dialog.Title className="text-sm font-semibold">{title}？</Dialog.Title>
          <Dialog.Description className="text-muted-foreground text-xs leading-5">
            {discard
              ? entries[0]?.staged
                ? '还原已暂存的更改。若文件还有未暂存编辑，或 Git 跳过了文件检查，则只取消暂存，保留工作区内容。'
                : '将从暂存区还原所选文件，未暂存的编辑会丢失。'
              : operation === 'keep-deletion'
                ? '将保留删除结果，尚存的文件会移至废纸篓。'
                : '请确认已检查并保存磁盘内容。将使用磁盘上的文件解决冲突并暂存。'}
            {discard && trash ? ' 需要移除文件时会将其移至系统废纸篓。' : null}
          </Dialog.Description>
          <ul className="bg-muted max-h-[30vh] overflow-auto rounded-md px-3 py-2 font-mono text-xs wrap-anywhere">
            {entries.map((row) => (
              <li key={row.path}>{row.path}</li>
            ))}
          </ul>
          {error && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button variant="outline" size="sm" disabled={shell.gitBusy}>
                取消
              </Button>
            </Dialog.Close>
            <Button
              variant={discard || operation === 'keep-deletion' ? 'destructive' : 'default'}
              size="sm"
              disabled={!version || shell.gitBusy || shell.workspaceLocked}
              onClick={() => void confirm()}
            >
              {title}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
