import { ActionPopover } from '../../shared/components/action-popover';
import type { ActionPopoverAnchor } from '../../shared/lib/action-popover';
import { protectPluginDocument } from './document-guard';
import { useLayoutEffect, useRef, useState } from 'react';
import { FilePlus, Save, X } from 'lucide-react';
import { PluginService, type PluginDocument, type PluginRef } from '../../../mygo';
import { useShell } from '../../store';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Input } from '../../ui/input';
import { pluginError, requestPlugin, getPlugins, type DocumentIntent } from '../client';
import { useApproval } from './review';
import { fileEditors } from '../model';
import PluginFrame, { type FrameActions } from '../panels/frame';

export type PluginFile = {
  intent: DocumentIntent;
  scope: PluginRef;
  branch: string;
  anchor?: ActionPopoverAnchor;
  doc?: PluginDocument;
  detached?: boolean;
};
export default function DocumentSurface({ file, close: onClose }: { file: PluginFile; close: () => void }) {
  const { intent, scope, branch, doc, detached } = file;
  const { manifest, item } = intent;
  const { actions } = useShell();
  const { approve, dialog } = useApproval();
  const frame = useRef<FrameActions>(null);
  const pending = useRef(false);
  const [busy, block] = useState(false);
  const [name, rename] = useState(intent.path + '未命名' + item.extension);
  const [error, fail] = useState('');
  const [dirty, mark] = useState(false);
  const [discard, ask] = useState(false);
  const current = useRef(doc);
  const edited = useRef(doc?.data ?? '');
  const waiting = useRef<((ok: boolean) => void) | null>(null);
  const attempt = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    attempt.current = () => {
      void perform('close');
    };
  });
  useLayoutEffect(() => {
    if (!doc) return;
    const release = protectPluginDocument(() => {
      if (pending.current || waiting.current) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        waiting.current = resolve;
        attempt.current();
      });
    });
    return () => {
      release();
      waiting.current?.(false);
      waiting.current = null;
    };
  }, [doc]);
  function close() {
    waiting.current?.(true);
    waiting.current = null;
    onClose();
  }
  function askDiscard(open: boolean) {
    ask(open);
    if (!open) {
      waiting.current?.(false);
      waiting.current = null;
    }
  }
  async function saveCopy() {
    if (!doc || pending.current) return;
    pending.current = true;
    block(true);
    try {
      if (!detached && frame.current) await frame.current.flush();
      const copy = edited.current;
      if (await PluginService.exportDraft(doc.path, doc.bytes, copy)) {
        actions.notifyToast('已另存草稿副本');
        if (detached || copy === edited.current) close();
      }
    } catch (e) {
      fail(pluginError(e));
    } finally {
      pending.current = false;
      block(false);
    }
  }
  function change(data: string) {
    edited.current = data;
    mark(data !== current.current?.data);
  }
  async function perform(action: 'close' | 'save' | 'create') {
    if (pending.current) return;
    if (!doc && action === 'close') {
      close();
      return;
    }
    if (detached) {
      if (action === 'close') {
        if (dirty) ask(true);
        else close();
      }
      return;
    }
    pending.current = true;
    block(true);
    fail('');
    try {
      if (action === 'create') {
        const request = await approve(manifest, scope, { kind: 'create', path: name, branch, command: item.id });
        if (!request) return;
        const created = await PluginService.document(request.id, 'create');
        close();
        actions.returnToWorkspaces();
        const editor = fileEditors(getPlugins(), created.path).find((e) => e.manifest.key === manifest.key);
        if (editor) requestPlugin({ kind: 'open', path: created.path, ...editor });
        else actions.openFile(created.path, undefined, undefined, 'permanent');
        return;
      }
      if (!current.current || !frame.current) throw new Error('编辑器未就绪');
      await frame.current.flush();
      const { path, version, data } = current.current;
      if (edited.current === data) {
        if (action === 'close') close();
        else actions.notifyToast('文件没有变化');
        return;
      }
      if (action === 'close') {
        ask(true);
        return;
      }
      const request = await approve(manifest, scope, {
        kind: 'save',
        command: item.id,
        branch,
        path,
        version,
        data: edited.current,
      });
      if (!request) return;
      current.current = await PluginService.document(request.id, 'save');
      mark(edited.current !== current.current.data);
      actions.notifyToast('已保存 ' + path);
    } catch (e) {
      fail(pluginError(e));
      if (action === 'close') ask(true);
    } finally {
      pending.current = false;
      block(false);
    }
  }
  const leave = () => void perform('close');
  const save = () => void perform('save');
  if (!doc)
    return (
      <ActionPopover anchor={file.anchor} title={'新建 ' + item.title} busy={busy} onClose={leave}>
        <header className="flex flex-col gap-2">
          <h2 className="font-semibold">新建 {item.title}</h2>
          <p className="text-muted-foreground text-xs break-all">
            {manifest.name} · {scope.project}
          </p>
        </header>
        <Input
          autoFocus
          value={name}
          aria-label="文件相对路径"
          disabled={busy}
          onFocus={(e) => e.target.setSelectionRange(intent.path.length, name.length - item.extension.length)}
          onChange={(e) => rename(e.target.value)}
        />
        {detached && (
          <p role="alert" className="text-destructive text-xs">
            插件或工作区已更改，请重新发起操作。
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive text-xs wrap-anywhere">
            {error}
          </p>
        )}
        <footer className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={leave}>
            取消
          </Button>
          <Button
            disabled={busy || detached || !name.toLowerCase().endsWith(item.extension.toLowerCase())}
            onClick={() => void perform('create')}
          >
            <FilePlus />
            创建文件
          </Button>
        </footer>
        {dialog}
      </ActionPopover>
    );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !discard) leave();
      }}
    >
      <DialogContent
        className="h-[92dvh] w-[94vw] max-w-none gap-0 overflow-hidden p-0"
        data-plugin-editor={item.id}
        showClose={false}
        aria-describedby={undefined}
        onInteractOutside={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            save();
          }
        }}
      >
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
          <DialogTitle className="min-w-0 flex-1 basis-40 text-sm font-medium wrap-anywhere">
            {item.title} · {doc.path}
          </DialogTitle>
          <span className="text-muted-foreground max-w-full text-xs wrap-anywhere">{dirty ? '未保存' : manifest.name}</span>
          {(detached || !!error) && dirty && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void saveCopy()}>
              另存副本
            </Button>
          )}
          {!detached && (
            <Button variant="outline" size="sm" disabled={busy} onClick={save}>
              <Save />
              保存
            </Button>
          )}
          <Button variant="ghost-muted" size="icon-sm" aria-label="关闭插件编辑器" disabled={busy} onClick={leave}>
            <X />
          </Button>
        </header>
        {error && (
          <p role="alert" className="text-destructive bg-destructive/5 px-4 py-2 text-sm wrap-anywhere">
            {error}
          </p>
        )}
        {detached ? (
          <div className="text-muted-foreground grid flex-1 place-items-center p-5 text-sm">
            插件或工作区已更改，编辑器已断开。{dirty && '可将最后收到的草稿另存为新文件。'}
          </div>
        ) : (
          <PluginFrame ref={frame} extension={intent} scope={scope} doc={doc} edit={change} save={save} />
        )}
        {dialog}
        {discard && (
          <Dialog open onOpenChange={askDiscard}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle className="font-medium">放弃未保存的编辑？</DialogTitle>
                <DialogDescription className="text-muted-foreground text-sm">{doc.path} 的磁盘文件将保持不变。</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => askDiscard(false)}>
                  {detached ? '取消' : '继续编辑'}
                </Button>
                <Button variant="destructive" onClick={close}>
                  放弃并关闭
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogContent>
    </Dialog>
  );
}
