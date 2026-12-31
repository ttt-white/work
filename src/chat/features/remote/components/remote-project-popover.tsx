import { ActionPopover } from '../../../shared/components/action-popover';
import type { ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { hostName, windowsHost } from '../../../shared/lib/remote-window';
import { Input } from '../../../ui/input';
import { Button } from '../../../ui/button';
import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useShell } from '@/chat/store';
import { RemoteDirectoryBrowser } from './remote-directory-browser';

export default function RemoteProjectPopover({
  anchor,
  selected,
  close,
}: {
  anchor: ActionPopoverAnchor;
  selected: ((path: string) => void) | undefined;
  close: () => void;
}) {
  const { shell, actions } = useShell();
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const choose = async (recent?: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      let target = recent;
      if (target) {
        if (!(await actions.openProject(target))) throw new Error('无法打开该项目，请检查主机目录或稍后重试');
      } else {
        const result = await actions.admitProjects(
          { kind: 'browse', paths: [path.trim()], name: '', url: '', parent: '' },
          new AbortController().signal,
          () => {},
        );
        target = result.workspace.path;
      }
      if (selected) selected(target);
      else actions.revealActiveWorkspace();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ActionPopover anchor={anchor} title="打开远程项目" busy={busy} wide onClose={close}>
      <header className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">打开远程项目</h2>
        <p className="text-muted-foreground text-sm">
          浏览「{hostName}」上当前账户可访问的磁盘与目录，或填写绝对路径。添加后会记入主机的最近项目。
        </p>
      </header>
      <RemoteDirectoryBrowser onSelect={setPath} disabled={busy} />
      {shell.workspace.recent.length > 0 && (
        <div className="max-h-52 overflow-auto">
          {shell.workspace.recent.map((p) => (
            <Button
              className="w-full justify-start"
              variant="ghost"
              disabled={busy}
              key={p.path}
              onClick={() => void choose(p.path)}
            >
              <FolderOpen />
              <span className="truncate">{p.name}</span>
              <span className="text-muted-foreground truncate text-xs">{p.path}</span>
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-3"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) void choose();
        }}
      >
        <Input
          aria-label="主机文件夹路径"
          autoComplete="off"
          placeholder={windowsHost ? 'D:\\项目\\应用' : '/home/me/project'}
          value={path}
          disabled={busy}
          onChange={(e) => setPath(e.target.value)}
        />
        {error && (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        )}
        <footer className="flex justify-end">
          <Button type="submit" disabled={busy || !path.trim()}>
            添加并打开
          </Button>
        </footer>
      </form>
    </ActionPopover>
  );
}
