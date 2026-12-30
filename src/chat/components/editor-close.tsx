import { requestDocumentClose, usePluginDocumentOpen } from '../plugins/document-guard';
import { isRemote } from '../lib/remote-window';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type EditorCloseRequest } from '@/mygo';
import type { FileTabState, ShellActions } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';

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

type DirtyFile = FileTabState & { draft: string };
type CloseAttempt = EditorCloseRequest & { discarded: Map<string, string> };
type WindowTargets = { files: DirtyFile[]; running: boolean; terminals: string[] };

// Do not remove buffers while the user works through the queue. Cancelling
// a later file (or a different window) leaves earlier discards recoverable.
export function useEditorClose({ files, running, terminals }: WindowTargets, actions: ShellActions) {
  const [pending, setPending] = useState<CloseAttempt>();
  const [holdAutoSave, setHoldAutoSave] = useState(false);
  const discarded = useRef<Map<string, string> | undefined>(undefined);
  const pluginDocument = usePluginDocumentOpen();
  const dirty = files.length > 0 || pluginDocument;
  const closingPlugin = useRef<number | undefined>(undefined);
  const checkWork = !isRemote && (running || terminals.length > 0);
  const previous = useRef({ dirty: false, checkWork: false });
  const syncing = useRef(Promise.resolve());
  useLayoutEffect(() => {
    if (!isMyGo()) return;
    const changed = discarded.current && files.some((file) => discarded.current?.get(file.id) !== file.draft);
    if (dirty === previous.current.dirty && checkWork === previous.current.checkWork && !changed) return;
    discarded.current = undefined;
    previous.current = { dirty, checkWork };
    // Keep transitions in order even when a save and a new edit land together.
    syncing.current = syncing.current
      .then(() => AppService.setWindowCloseState(dirty, checkWork))
      .catch(() => {
        actions.notifyToast('无法更新窗口的关闭保护，请在关闭前手动保存文件并检查运行中的任务');
      });
  });
  useEffect(() => {
    if (!isMyGo()) return;
    const offRequest = events.editorCloseRequested.on((request) => {
      if (closingPlugin.current === request.id) return;
      const next = () => setPending((old) => (old?.id === request.id ? old : { ...request, discarded: new Map() }));
      const check = requestDocumentClose();
      if (!check) return next();
      closingPlugin.current = request.id;
      void check
        .catch(() => false)
        .then((ok) => {
          closingPlugin.current = undefined;
          if (ok) next();
          else void AppService.resolveEditorClose(request.id, false).catch(() => {});
        });
    });
    const offCancel = events.editorQuitCanceled.on(() => {
      discarded.current = undefined;
      setHoldAutoSave(false);
    });
    return () => {
      offRequest();
      offCancel();
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);
  const remaining = pending ? files.filter((file) => pending.discarded.get(file.id) !== file.draft) : [];
  const current = remaining[0];
  const resolving = useRef<number | undefined>(undefined);
  const finish = useCallback(
    (request: CloseAttempt, confirm: boolean) => {
      if (resolving.current === request.id) return;
      resolving.current = request.id;
      const hold = confirm && request.quitting && request.discarded.size > 0;
      if (hold) discarded.current = request.discarded;
      void syncing.current
        .then(() => {
          if (hold && discarded.current === request.discarded) setHoldAutoSave(true);
          return AppService.resolveEditorClose(request.id, confirm);
        })
        .then(() => {
          setPending((old) => (old === request ? undefined : old));
        })
        .catch(() => {
          resolving.current = undefined;
          setHoldAutoSave(false);
          setPending((old) => (old === request ? undefined : old));
          actions.notifyToast('无法完成窗口关闭请求，请重试');
        });
    },
    [actions],
  );
  // Probe only after all file choices are made. An older result must never
  // close a window after switching PTYs or starting another chat.
  const terminalKey = pending && !pending.quitting && !current && !running && terminals.length ? JSON.stringify(terminals) : '';
  const [busyTerminals, setBusyTerminals] = useState<{ requestId: number; key: string }>();
  useEffect(() => {
    if (!pending || current || resolving.current === pending.id) return;
    if (pending.quitting || !checkWork) return finish(pending, true);
    if (!terminalKey) return;
    let canceled = false;
    void AppService.terminalHasWork(JSON.parse(terminalKey))
      .catch(() => true)
      .then((busy) => {
        if (canceled) return;
        if (busy) setBusyTerminals({ requestId: pending.id, key: terminalKey });
        else finish(pending, true);
      });
    return () => {
      canceled = true;
    };
  }, [pending, current, finish, checkWork, terminalKey]);

  if (
    pending &&
    !isRemote &&
    !pending.quitting &&
    !current &&
    (running || (busyTerminals?.requestId === pending.id && busyTerminals.key === terminalKey))
  ) {
    return (
      <RunningCloseDialog
        kind="window"
        key={pending.id}
        resolve={(confirm, skip) => {
          if (confirm && skip) actions.setConfirmRunningClose(false);
          finish(pending, confirm);
        }}
      />
    );
  }

  if (!pending || !current) return pending || holdAutoSave ? <></> : null;
  const busy = !!(current.saving || current.moving || current.reloading);
  return (
    <UnsavedFileDialog
      key={current.id}
      intent={pending.quitting ? 'quit' : 'window'}
      request={{
        title: current.projectPath + '/' + current.path,
        hasNext: remaining.length > 1,
        saving: busy,
        error: current.saveError ?? '',
      }}
      resolve={(choice) => {
        if (busy) return;
        if (choice === 'cancel') finish(pending, false);
        else if (choice === 'save') void actions.saveFile(current.id);
        else setPending({ ...pending, discarded: new Map(pending.discarded).set(current.id, current.draft) });
      }}
    />
  );
}
