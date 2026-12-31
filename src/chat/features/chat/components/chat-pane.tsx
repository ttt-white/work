import { useChatExtension } from '../lib/chat-extension';
import { retryableLazy } from '../../../shared/components/retryable-lazy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { absoluteFilePath, hasFileDrag, readFileDrag } from '@/chat/features/workspace/lib/workspace-drag';
import { ConversationFiles } from '@/chat/features/files/lib/conversation-files';
import { fileScopeOf } from '@/chat/features/files/lib/workspace-files';
import { Paperclip } from 'lucide-react';

import { useWorkerFeed } from '@/chat/features/orchestration/lib/use-worker-feed';
import { Composer } from '@/chat/features/composer/components/composer';
import { Transcript } from '@/chat/features/transcript/components/transcript';
import { useChatAppearance } from '@/chat/features/settings/lib/use-chat-appearance';
import { useChat, useShellFields } from '@/chat/store';
import { cn } from '@/lib/class-names';

const WorkerDock = retryableLazy('编排状态', async () => ({ default: (await import('../../orchestration/components/dock')).WorkerDock }));

function ChatWorkers({ tabId, addressed }: { tabId: string; addressed: boolean }) {
  const rows = useWorkerFeed();
  if (!addressed && !rows.some((row) => row.sourceTab === tabId)) return null;
  return <WorkerDock />;
}

function FileDropOverlay({ workspace }: { workspace: boolean }) {
  return (
    <div
      data-native-chat-drop-overlay="true"
      className="bg-chat-canvas/80 pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
    >
      <div className="border-foreground/30 bg-card shadow-floating flex flex-col items-center gap-1 rounded-xl border border-dashed px-8 py-5 text-center">
        <span className="bg-foreground/10 mb-1 flex size-9 items-center justify-center rounded-full">
          <Paperclip className="size-4.5" />
        </span>
        <span className="text-sm font-medium">{workspace ? '松开以添加文件引用或图片' : '松开以添加附件'}</span>
        {!workspace ? <span className="text-muted-foreground text-xs">支持图片和 UTF-8 文本文件</span> : null}
      </div>
    </div>
  );
}

export function ChatPane() {
  const extension = useChatExtension();
  const { state, actions } = useChat();
  const { shell, actions: shellActions } = useShellFields('settingsOpen', 'automationPage', 'workspaceBusy');
  const { tabId, isActiveGroup } = state;
  useEffect(() => {
    if (!extension && isActiveGroup && !shell.settingsOpen && !shell.automationPage && !document.hidden && document.hasFocus()) {
      shellActions.markAgentRead(tabId, true);
    }
  }, [extension, isActiveGroup, shell.settingsOpen, shell.automationPage, shellActions, tabId]);
  const fileInsertion = useRef<((paths: string[]) => void) | null>(null);
  const [workspaceDrag, setWorkspaceDrag] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);
  const hasFiles = (event: React.DragEvent) => hasFileDrag(event.dataTransfer) || event.dataTransfer.types.includes('Files');
  useEffect(() => {
    if (!dragActive) return;
    const end = () => {
      dragDepth.current = 0;
      setDragActive(false);
    };
    window.addEventListener('dragend', end, true);
    window.addEventListener('drop', end, true);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('dragend', end, true);
      window.removeEventListener('drop', end, true);
      window.removeEventListener('blur', end);
    };
  }, [dragActive]);
  const workspaceKey = JSON.stringify([state.workspace.path, state.workspace.branch, state.workspace.detached]);
  const { path, branch, detached } = state.workspace;
  const folder = useMemo(
    () => ({ workspace: { path, branch, detached }, chatId: state.tabId }),
    [path, branch, detached, state.tabId],
  );
  const { width, appearanceStyle } = useChatAppearance();
  return (
    <div
      data-native-chat-root="true"
      data-native-chat-pane={state.tabId}
      data-native-chat-working={state.isWorking ? 'true' : 'false'}
      data-native-chat-width={width}
      style={appearanceStyle}
      className={cn(
        'native-chat-appearance bg-chat-canvas relative flex h-full min-h-0 w-full flex-col overflow-hidden outline-none',
      )}
      onDragEnter={(event) => {
        if (extension || !hasFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth.current += 1;
        setWorkspaceDrag(hasFileDrag(event.dataTransfer));
        setDragActive(true);
      }}
      onDragOverCapture={(event) => {
        if (extension || !hasFiles(event)) {
          return;
        }
        event.preventDefault();
        if (hasFileDrag(event.dataTransfer)) event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (extension || !hasFiles(event)) {
          return;
        }
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
          setDragActive(false);
        }
      }}
      onDropCapture={(event) => {
        if (extension || !hasFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth.current = 0;
        setDragActive(false);
        const scope = fileScopeOf(state.workspace);
        const drag = readFileDrag(event.dataTransfer, JSON.stringify(scope));
        if (!drag || shell.workspaceBusy) {
          shellActions.notifyToast('只能拖入当前工作区的文件');
          return;
        }
        const images = drag.rows.filter((row) => !row.directory && /\.(png|jpe?g|webp|gif)$/i.test(row.path));
        const references = drag.rows.filter((row) => !images.includes(row)).map((row) => absoluteFilePath(drag.root, row.path));
        if (references.some((path) => /[\r\n\0]/.test(path))) {
          shellActions.notifyToast('无法引用含换行符的路径');
          return;
        }
        if (references.length) fileInsertion.current?.(references);
        if (images.length) void actions.addFiles({ images, scope });
      }}
      onDrop={(event) => {
        if (extension || !hasFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth.current = 0;
        setDragActive(false);
        const files = [...(event.dataTransfer.files ?? [])];
        if (files.length > 0) {
          void actions.addFiles(files);
        }
      }}
    >
      <ConversationFiles value={folder}>
        <Transcript key={`transcript:${workspaceKey}`} />
      </ConversationFiles>
      {!extension && <ChatWorkers key={state.tabId} tabId={state.tabId} addressed={!!state.coordinatorTarget} />}
      <Composer key={`composer:${workspaceKey}`} fileInsertion={fileInsertion} />
      {dragActive ? <FileDropOverlay workspace={workspaceDrag} /> : null}
    </div>
  );
}
