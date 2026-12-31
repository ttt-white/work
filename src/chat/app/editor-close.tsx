import { requestDocumentClose, usePluginDocumentOpen } from '../plugins/workspace/document-guard';
import { isRemote } from '../shared/lib/remote-window';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { retryableDialog } from '../shared/components/retryable-lazy';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type EditorCloseRequest } from '@/mygo';
import type { FileTabState, ShellActions } from '@/chat/store';

const RunningCloseDialog = retryableDialog(
  '关闭窗口',
  async () => ({
    default: (await import('./editor-close-dialogs')).RunningCloseDialog,
  }),
  ({ resolve }) => resolve(false, false),
);
const UnsavedFileDialog = retryableDialog(
  '未保存的更改',
  async () => ({
    default: (await import('./editor-close-dialogs')).UnsavedFileDialog,
  }),
  ({ resolve }) => resolve('cancel'),
);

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
