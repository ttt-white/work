import * as AlertDialog from '@/chat/ui/alert-dialog-base';
import { useEffect, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type WorkspaceConfirmation } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { useShell } from '@/chat/store';

export function ExplorerConfirmation() {
  const { shell } = useShell();
  const [request, show] = useState<WorkspaceConfirmation>();
  const busy = useRef(false);
  useEffect(() => {
    if (!isMyGo()) return;
    const opened = events.workspaceConfirmationRequested.on((req) => {
      busy.current = false;
      show(req);
    });
    const closed = events.workspaceConfirmationClosed.on((id) => show((prev) => (prev?.id === id ? undefined : prev)));
    return () => {
      opened();
      closed();
    };
  }, []);
  const stale = !!request && shell.workspace.path !== request.project;
  useEffect(() => {
    if (request && stale) void AppService.resolveWorkspaceConfirmation(request.id, false).catch(() => {});
  }, [stale, request]);
  if (!request || stale) return null;
  const trash = request.kind === 'delete';
  const finish = async (yes: boolean) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await AppService.resolveWorkspaceConfirmation(request.id, yes);
    } catch {
      show((prev) => (prev === request ? undefined : prev));
    }
  };
  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) void finish(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[130] bg-black/35" />
        <AlertDialog.Content
          data-file-confirmation={request.kind}
          className="work-dialog fixed top-1/2 left-1/2 z-[131] w-[calc(100vw-2rem)] max-w-md -translate-1/2 space-y-4 p-4 outline-none"
        >
          <AlertDialog.Title className="text-base font-semibold">
            {trash ? '无法移到废纸篓，要永久删除吗？' : '允许只读浏览项目外的链接目标吗？'}
          </AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground text-sm">
            {trash
              ? '此操作无法撤销。请确认要永久删除的路径。'
              : '此链接指向当前项目之外。只在当前窗口的这个项目中允许读取，切换项目后需要重新确认。'}
          </AlertDialog.Description>
          <div className="border-border/70 bg-muted/35 scrollbar-sleek max-h-[40vh] overflow-y-auto rounded-md border px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap select-text">
            {request.path}
          </div>
          <div className="flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">取消</Button>
            </AlertDialog.Cancel>
            <Button variant={trash ? 'destructive' : 'default'} onClick={() => void finish(true)}>
              {trash ? '永久删除' : '只读打开'}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
