import { useMemo, useRef, useState } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import { mentionHistoryFor, rankMentionFiles, rememberMentionFile } from '@/chat/features/composer/lib/mention-files';
import { fileName, fileParent } from '@/chat/features/files/lib/workspace-files';
import { useShellFields } from '@/chat/store';
import { FileTypeIcon } from './file-type-icon';

export default function QuickOpen({ close }: { close: () => void }) {
  const { shell, actions } = useShellFields('workspace', 'activeGroupId', 'workspaceDetailsBusy');
  const { path, files } = shell.workspace;
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const accepted = useRef(false);
  const [previous] = useState(() => document.activeElement);
  const text = query.trim();
  // Prefer an actual filename containing a colon over interpreting its suffix as a position.
  const match = !files.includes(text) && /^(.*?):([1-9]\d*)(?::([1-9]\d*))?$/.exec(text);
  const term = match ? match[1]! : text;
  const matches = useMemo(() => rankMentionFiles(term, files, mentionHistoryFor(path)), [term, files, path]);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/40" />
        <Dialog.Content
          data-quick-open=""
          className="bg-popover text-popover-foreground border-floating-border shadow-floating fixed top-[min(10%,4rem)] left-1/2 z-[76] w-[40rem] max-w-[94vw] -translate-x-1/2 overflow-hidden rounded-xl border outline-none"
          onEscapeKeyDown={(e) => {
            if (e.isComposing || e.keyCode === 229) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!accepted.current && previous instanceof HTMLElement && previous.isConnected)
              previous.focus({ preventScroll: true });
          }}
        >
          <Dialog.Title className="sr-only">转到文件</Dialog.Title>
          <Dialog.Description className="sr-only">搜索当前工作区文件，可在文件名后输入行号和列号</Dialog.Description>
          <Command
            loop
            shouldFilter={false}
            value={matches.includes(selected) ? selected : (matches[0] ?? '')}
            onValueChange={setSelected}
            onKeyDownCapture={(e) => {
              if (e.key === 'Enter' && (e.repeat || e.nativeEvent.isComposing || e.keyCode === 229)) e.stopPropagation();
            }}
          >
            <CommandInput
              aria-label="转到文件"
              placeholder="转到文件…"
              className="h-8 py-0"
              value={query}
              onValueChange={(next) => {
                setQuery(next);
                setSelected('');
              }}
            />
            <CommandList className="p-1">
              <CommandEmpty>{shell.workspaceDetailsBusy ? '正在读取文件…' : '没有匹配的文件'}</CommandEmpty>
              {matches.map((file) => (
                <CommandItem
                  key={file}
                  value={file}
                  className="min-h-8 min-w-0 px-2 py-1 text-[13px]"
                  title={file}
                  onSelect={() => {
                    if (accepted.current) return;
                    accepted.current = true;
                    rememberMentionFile(path, file);
                    close();
                    actions.openFile(
                      file,
                      shell.activeGroupId,
                      match ? { line: Number(match[2]), column: Number(match[3] ?? 1) } : undefined,
                    );
                  }}
                >
                  <FileTypeIcon path={file} className="size-3.5 shrink-0" />
                  <span className="max-w-[70%] shrink-0 truncate">{fileName(file)}</span>
                  <span className="text-muted-foreground min-w-0 truncate">{fileParent(file)}</span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
          <div className="border-border/60 text-muted-foreground flex justify-end gap-4 border-t px-3 py-2 text-[11px]">
            <span>文件名:行号:列号</span>
            <span>↑ ↓ 选择</span>
            <span>Enter 打开</span>
            <span>Esc 取消</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
