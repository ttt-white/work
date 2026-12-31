import { requestPlugin, usePlugins } from '../../../plugins/client';
import { contributionKey, fileEditors, previewProviders } from '../../../plugins/model';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { editorSource } from '@/chat/features/editor/lib/editor-view';
import { watchDirectory } from '@/chat/features/files/lib/directory-watch';
import { fileParent, structuredView } from '@/chat/features/files/lib/workspace-files';
import { scopedShortcut } from '@/chat/shared/lib/keyboard-bindings';
import type { DiffNavigation } from '@/chat/features/editor/lib/monaco';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import * as AlertDialog from '@/chat/ui/alert-dialog-base';
import * as Dialog from '@/chat/ui/dialog-base';
import { Check, Copy, FileText, RefreshCw, Save, TriangleAlert } from 'lucide-react';
import { WorkspaceEditorBody, WorkspaceEditorControls } from '../../editor/components/workspace-editor-surface';
import { Button } from '@/chat/ui/button';
import { isDirtyFileTab, useShell, type FileTabState } from '@/chat/store';

const SharedFilePreview = lazy(() =>
  import('../../../plugins/workspace/shared-file-preview').then((m) => ({ default: m.SharedFilePreview })),
);
const ExternalFileCompareDialog = lazy(() =>
  import('@/chat/features/editor/components/external-file-compare-dialog').then((m) => ({
    default: m.ExternalFileCompareDialog,
  })),
);

export default function FilePane({ tab, groupId }: { tab: FileTabState; groupId: string }) {
  const { actions, shell } = useShell();
  const [navigation, setNavigation] = useState<DiffNavigation | null>(null);
  const [copied, setCopied] = useState(false);
  const [compareDraft, setCompareDraft] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState<{ disk: string; draft: string } | null>(null);
  const overwriteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const editorRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [viewing, setViewing] = useState(false);
  const { snapshot } = usePlugins();
  const canPreviewText =
    !tab.documentPreview &&
    !tab.readOnly &&
    !!tab.diskVersion &&
    !isDirtyFileTab(tab) &&
    snapshot?.project === tab.projectPath &&
    previewProviders(snapshot, tab.path).length > 0;
  const previewText = canPreviewText && viewing;
  const editable = tab.status === 'ready' && isMyGo() && !tab.documentPreview && !previewText;
  const canEdit = editable && !tab.readOnly;
  const editors =
    !tab.linked && !tab.sessionLog && !tab.previewOnly && snapshot?.project === tab.projectPath
      ? fileEditors(snapshot, tab.path)
      : [];
  const { id } = tab;
  const previewFile = useMemo(() => {
    const doc =
      tab.documentPreview ??
      (previewText && tab.diskVersion
        ? {
            kind: 'text',
            version: tab.diskVersion,
            content: tab.content,
            size: new TextEncoder().encode(tab.content).length,
          }
        : null);
    return doc && { name: tab.path.split('/').pop() || tab.title, path: tab.path, project: tab.projectPath, doc };
  }, [tab.documentPreview, tab.path, tab.projectPath, tab.title, tab.diskVersion, previewText, tab.content]);
  const previewOpen = Boolean(previewFile);
  useEffect(() => {
    if (!canEdit && tab.markdownMode !== 'preview' && !previewOpen) return;
    const controller = new AbortController();
    let inFlight = false;
    const check = () => void checkDisk();
    async function checkDisk() {
      if (inFlight || controller.signal.aborted || document.hidden) return;
      inFlight = true;
      try {
        await actions.checkFileOnDisk(id, controller.signal);
      } finally {
        inFlight = false;
      }
    }
    void check();
    const stopWatching = watchDirectory(tab.projectPath, fileParent(tab.path), (events) => {
      for (const event of events)
        if (event.op === 'rename' && event.previous) actions.followFileRename(tab.projectPath, event.previous, event.path);
      if (!events.length || events.some((event) => event.path === tab.path || event.previous === tab.path)) void check();
    });
    const interval = window.setInterval(() => void check(), 60000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      controller.abort();
      stopWatching();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [actions, canEdit, id, tab.path, tab.projectPath, tab.markdownMode, previewOpen]);
  useEffect(() => {
    if (!tab.sessionLog) return;
    let inFlight = false;
    const refresh = () => {
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      void actions.refreshSessionLog(id).finally(() => {
        inFlight = false;
      });
    };
    const interval = window.setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [actions, id, tab.sessionLog]);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const linked = editorSource(shell.root, tab);
  const content = linked.draft ?? linked.content;
  const dirty = isDirtyFileTab(tab);
  const busy = !!(tab.saving || tab.reloading);
  const reload = async (fromCompare = false) => {
    if (!(await actions.reloadFileFromDisk(id))) return;
    if (fromCompare) setCompareDraft(null);
    else editorRef.current?.focus();
  };

  const keepEdits = async (reviewedDisk: string) => {
    if (await actions.keepFileEdits(id, reviewedDisk)) setCompareDraft(null);
  };
  const confirmOverwrite = async () => {
    if (!overwrite) return;
    await actions.overwriteFileFromDraft(id, overwrite);
    setOverwrite(null);
  };

  const copyContent = () => {
    if (tab.status !== 'ready' || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(content)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };

  return (
    <>
      <Dialog.Root
        open={compareDraft !== null}
        onOpenChange={(open) => {
          if (!open) setCompareDraft(null);
          else if (dirty) setCompareDraft(content);
        }}
      >
        <div
          className="file-pane"
          data-file-pane={tab.path}
          onKeyDownCapture={(event) => {
            if (
              scopedShortcut('editor', event.nativeEvent) !== 'toggle-changes' ||
              !canEdit ||
              tab.sessionLog ||
              !shell.workspace.branch ||
              shell.workspace.gitWarning ||
              structuredView(tab.path) === 'notebook'
            )
              return;
            if (
              !(event.target instanceof Element) ||
              !event.currentTarget.contains(event.target) ||
              event.target.closest('input, textarea:not(.inputarea), [data-review-card], [role="dialog"], [role="menu"]')
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            actions.setEditorMode(tab.id, tab.editingChanges ? 'edit' : 'changes');
          }}
        >
          <div className="file-pane-toolbar">
            <span className="file-pane-path" ref={titleOnOverflow(tab.path)}>
              {tab.path}
            </span>
            <div className="file-pane-toolbar-right">
              {canPreviewText && (
                <Button size="xs" variant="outline" disabled={busy} onClick={() => setViewing(!viewing)}>
                  {previewText ? '返回编辑' : '只读预览'}
                </Button>
              )}
              {editors.map((ext) => (
                <Button
                  key={contributionKey(ext.manifest, ext.item)}
                  size="xs"
                  variant="outline"
                  disabled={busy || dirty}
                  tooltip={dirty ? '请先保存当前文件' : ext.manifest.name}
                  onClick={() => requestPlugin({ kind: 'open', path: tab.path, ...ext })}
                >
                  使用 {ext.item.title} 打开
                </Button>
              ))}
              {editable && !tab.sessionLog && <WorkspaceEditorControls tab={tab} groupId={groupId} navigation={navigation} />}
              <span className="file-pane-readonly" role="status">
                {tab.readOnly
                  ? tab.sessionLog
                    ? '会话日志 · 只读'
                    : '只读'
                  : editable
                    ? tab.saving
                      ? '保存中…'
                      : tab.reloading === 'keep'
                        ? '确认磁盘版本中…'
                        : tab.reloading
                          ? '重载中…'
                          : dirty
                            ? '未保存'
                            : ''
                    : '只读'}
              </span>
              {canEdit ? (
                <Button
                  variant="plain"
                  type="button"
                  className="app-right-toolbar-btn disabled:opacity-40"
                  aria-label="保存文件"
                  shortcut="save"
                  disabled={!dirty || busy}
                  onClick={() => {
                    void actions.saveFile(tab.id);
                  }}
                >
                  <Save />
                </Button>
              ) : null}
              {tab.status === 'ready' && !tab.documentPreview ? (
                <Button
                  variant="plain"
                  type="button"
                  className="app-right-toolbar-btn"
                  tooltip
                  aria-label={copied ? '已复制文件内容' : '复制文件内容'}
                  onClick={copyContent}
                >
                  {copied ? <Check /> : <Copy />}
                </Button>
              ) : null}
            </div>
          </div>
          <div className="file-pane-scroll flex flex-col">
            {tab.status === 'loading' ? (
              <div className="file-pane-status" role="status">
                <RefreshCw className="animate-spin" />
                <span>正在读取文件…</span>
              </div>
            ) : null}
            {tab.status === 'error' ? (
              <div className="file-pane-status" role="alert">
                <FileText />
                <span>{tab.error || '无法读取文件'}</span>
                <Button variant="plain" type="button" className="file-pane-retry" onClick={() => actions.retryOpenFile(tab.id)}>
                  <RefreshCw className="size-3.5" />
                  重试
                </Button>
              </div>
            ) : null}
            {tab.status === 'ready' ? (
              <>
                {tab.sessionLogError ? (
                  <div
                    className="border-status-warning/20 bg-status-warning/10 text-foreground flex shrink-0 items-center gap-2 border-b px-4 py-2 text-xs"
                    role="alert"
                  >
                    <TriangleAlert className="text-status-warning-text size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">无法刷新会话日志：{tab.sessionLogError}</span>
                    <Button type="button" size="xs" variant="outline" onClick={() => void actions.refreshSessionLog(tab.id)}>
                      重试
                    </Button>
                  </div>
                ) : null}
                {tab.sessionLogTruncated ? (
                  <div className="border-border text-muted-foreground shrink-0 border-b px-4 py-2 text-xs">
                    只读快照已达到 512 KB 安全上限，显示内容可能不完整。
                  </div>
                ) : null}
                {tab.diskChange ? (
                  <div className="border-status-warning/20 bg-status-warning/10 text-foreground flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2 text-xs font-medium">
                    <div role="alert" className="flex min-w-0 flex-1 basis-56 items-center gap-2">
                      <TriangleAlert className="text-status-warning-text size-3.5 shrink-0" />
                      <span>
                        {tab.diskChange.kind === 'changed'
                          ? '此文件已在磁盘上更改。未保存的编辑已保留，不会自动覆盖磁盘版本。'
                          : `无法重新读取磁盘文件：${tab.diskChange.message}。当前编辑器内容已保留。`}
                      </span>
                    </div>
                    {dirty ? (
                      <div className="flex shrink-0 items-center gap-1">
                        {tab.diskChange.kind === 'changed' ? (
                          <Dialog.Trigger asChild>
                            <Button type="button" size="xs" variant="outline" data-file-disk-compare="" disabled={busy}>
                              比较
                            </Button>
                          </Dialog.Trigger>
                        ) : null}
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-file-disk-reload=""
                          disabled={busy}
                          onClick={() => void reload()}
                        >
                          从磁盘重载
                        </Button>
                        {tab.diskChange.kind === 'changed' ? (
                          <Button
                            ref={overwriteTriggerRef}
                            type="button"
                            size="xs"
                            variant="outline"
                            data-file-disk-overwrite=""
                            aria-haspopup="dialog"
                            disabled={busy}
                            onClick={() => {
                              if (tab.diskChange?.kind === 'changed')
                                setOverwrite({ disk: tab.diskChange.content, draft: tab.draft });
                            }}
                          >
                            覆盖
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {tab.saveError ? (
                  <div role="alert" className="border-border text-destructive shrink-0 border-b px-3 py-2 text-xs">
                    {tab.saveError}
                  </div>
                ) : null}
                {previewFile ? (
                  <Suspense fallback={null}>
                    <SharedFilePreview file={previewFile} tab={tab} />
                  </Suspense>
                ) : (
                  <WorkspaceEditorBody
                    tab={tab}
                    groupId={groupId}
                    editorRef={editorRef}
                    onDiffNavigation={setNavigation}
                    readOnly={!canEdit || !!tab.saving || !!tab.moving}
                  />
                )}
              </>
            ) : null}
          </div>
        </div>
        {compareDraft !== null ? (
          <Suspense fallback={null}>
            <ExternalFileCompareDialog
              projectPath={tab.projectPath}
              path={tab.path}
              draft={compareDraft}
              editorRef={editorRef}
              reloadDisabled={busy || !dirty}
              reloadError={tab.diskChange?.kind === 'unavailable' ? tab.diskChange.message : null}
              keepDisabled={busy || !dirty || content !== compareDraft}
              keepError={tab.saveError ?? null}
              onReload={() => void reload(true)}
              onKeep={(disk) => void keepEdits(disk)}
            />
          </Suspense>
        ) : null}
      </Dialog.Root>
      <AlertDialog.Root
        open={overwrite !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setOverwrite(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-[100] bg-black/40" />
          <AlertDialog.Content
            className="border-border bg-popover text-popover-foreground shadow-floating fixed top-1/2 left-1/2 z-[101] w-[calc(100vw-2rem)] max-w-sm -translate-1/2 rounded-xl border p-4"
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (overwriteTriggerRef.current ?? editorRef.current)?.focus();
            }}
          >
            <AlertDialog.Title className="text-sm font-semibold">覆盖磁盘文件？</AlertDialog.Title>
            <AlertDialog.Description className="text-muted-foreground mt-2 text-sm break-words">
              将用未保存的编辑替换「{tab.path}」的磁盘内容。如果磁盘文件再次更改，本次覆盖将被拒绝。
            </AlertDialog.Description>
            <div className="mt-4 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" size="sm" variant="outline" disabled={busy}>
                  取消
                </Button>
              </AlertDialog.Cancel>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                data-file-overwrite-confirm=""
                disabled={busy || !dirty}
                onClick={() => void confirmOverwrite()}
              >
                {tab.saving ? '保存中…' : '覆盖磁盘'}
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}
