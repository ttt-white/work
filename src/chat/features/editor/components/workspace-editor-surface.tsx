import type { DiffNavigation } from '@/chat/features/editor/lib/monaco';
import { withShortcut } from '@/chat/shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/chat/ui/tooltip';
import { editorSource } from '@/chat/features/editor/lib/editor-view';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuShortcut,
} from '@/chat/ui/dropdown-menu';
import { markdownParts, richMarkdownSize } from '@/chat/features/markdown/lib/markdown-source';
import { lazy, Suspense, useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import * as ContextMenu from '@/chat/ui/context-menu';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Code,
  Columns2,
  Ellipsis,
  ListTree,
  Eye,
  FileText,
  GitCompareArrows,
  Pencil,
  Rows2,
  NotebookText,
  Table,
} from 'lucide-react';
import { useShell, type FileTabState } from '@/chat/store';
import { isMarkdown, structuredView } from '@/chat/features/files/lib/workspace-files';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { useEditorPreferences, updateEditorPreferences } from '@/chat/features/editor/lib/editor-preferences';
import { useDiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { Button } from '@/chat/ui/button';
import { AppService } from '@/mygo';
import { WorkspaceTextEditor } from './workspace-text-editor';
import { ReviewNotesMenu } from '../../source-control/components/review-notes-menu';

const Source = lazy(() => import('./monaco-source-editor'));
const MarkdownDocument = lazy(() => import('../../markdown/components/markdown-document'));
const TableDocument = lazy(() => import('./table-editor'));
const NotebookDocument = lazy(() => import('./notebook-editor'));
const VectorDocument = lazy(() => import('./vector-preview'));
const modes = {
  source: { label: '源码', icon: Code },
  rich: { label: '富文本编辑器', icon: Pencil },
  edit: { label: '编辑', icon: FileText },
  changes: { label: '更改', icon: GitCompareArrows },
};
function useEditorMode(tab: FileTabState) {
  const { shell } = useShell();
  const settings = useEditorPreferences();
  const markdown = isMarkdown(tab.path) && !tab.sessionLog;
  const structured = tab.sessionLog ? null : structuredView(tab.path);
  const git = !!shell.workspace.branch && !shell.workspace.gitWarning;
  const mode =
    tab.editingChanges && git && structured !== 'notebook'
      ? 'changes'
      : markdown
        ? (tab.markdownMode ?? settings.markdown)
        : structured
          ? (tab.structuredMode ?? 'rich')
          : 'edit';
  return { markdown, structured, git, mode, settings };
}
type ViewProps = { tab: FileTabState; groupId: string };
type BodyProps = ViewProps & {
  editorRef: RefObject<HTMLElement | null>;
  readOnly: boolean;
  onDiffNavigation: (value: DiffNavigation | null) => void;
};
export function WorkspaceEditorControls({ tab, groupId, navigation }: ViewProps & { navigation: DiffNavigation | null }) {
  const { actions, shell } = useShell();
  const { markdown, structured, git, mode, settings } = useEditorMode(tab);
  const [options, toggle] = useDiffPreferences();
  const { labels, hints, aria } = useKeyboardBindings();
  const source = editorSource(shell.root, tab);
  const documentMode = mode === 'preview' || mode === 'rich';
  const hasFrontMatter = markdown && documentMode && markdownParts(source.draft ?? source.content).frontMatter !== null;
  const menu = (
    <>
      {markdown && (
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label="目录"
          className="disabled:pointer-events-auto disabled:cursor-not-allowed"
          tooltip={documentMode ? '目录' : '目录可在富文本模式或预览模式下使用'}
          disabled={!documentMode}
          aria-pressed={!!source.showOutline}
          onClick={() => actions.setEditorPanel(source.id, 'showOutline', !source.showOutline)}
        >
          <ListTree />
        </Button>
      )}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost-muted" size="icon-xs" data-editor-actions-trigger="" aria-label="更多操作">
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4}>
          <DropdownMenuCheckboxItem
            checked={mode === 'changes' ? options.wrap : settings.wordWrap}
            onCheckedChange={(v) => (mode === 'changes' ? toggle('wrap', v) : updateEditorPreferences({ wordWrap: v }))}
          >
            自动换行
            {!documentMode && labels['word-wrap'] && <DropdownMenuShortcut>{labels['word-wrap']}</DropdownMenuShortcut>}
          </DropdownMenuCheckboxItem>
          {mode === 'changes' && (
            <DropdownMenuCheckboxItem checked={options.whitespace} onCheckedChange={(v) => toggle('whitespace', v)}>
              显示空白字符
            </DropdownMenuCheckboxItem>
          )}
          {hasFrontMatter && (
            <DropdownMenuCheckboxItem
              checked={!source.hideFrontMatter}
              onCheckedChange={(v) => actions.setEditorPanel(source.id, 'hideFrontMatter', !v)}
            >
              前言
            </DropdownMenuCheckboxItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
  if (tab.readOnly) return mode === 'preview' ? menu : null;
  const columns: (keyof typeof modes)[] = markdown || structured ? ['source', 'rich'] : ['edit'];
  if (git && structured !== 'notebook') columns.push('changes');
  const special =
    structured === 'table'
      ? { label: '表格', icon: Table }
      : structured === 'notebook'
        ? { label: '笔记本', icon: NotebookText }
        : { label: '预览', icon: Eye };
  const views = (
    <ToggleGroup
      type="single"
      variant="outline"
      density="compact"
      value={mode}
      aria-label="视图"
      onValueChange={(next) => {
        if (columns.includes(next as keyof typeof modes)) actions.setEditorMode(tab.id, next as keyof typeof modes);
      }}
      className="h-[23px]"
    >
      {columns.map((id) => {
        const { label, icon: Icon } = id === 'rich' && structured ? special : modes[id];
        return (
          <Tooltip key={id}>
            <ToggleGroupItem
              asChild
              value={id}
              className="data-[state=on]:border-foreground/20 data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground h-[23px] min-w-6 px-2 data-[state=on]:shadow-xs"
            >
              <TooltipTrigger
                type="button"
                aria-label={label}
                aria-keyshortcuts={id === 'changes' ? aria['toggle-changes'] : undefined}
              >
                <Icon className="size-3.5" />
              </TooltipTrigger>
            </ToggleGroupItem>
            <TooltipContent sideOffset={6}>
              {id === 'changes' ? withShortcut('未提交的更改', hints['toggle-changes']) : label}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </ToggleGroup>
  );
  return (
    <>
      {mode === 'changes' && <ReviewNotesMenu path={tab.path} groupId={groupId} />}
      {markdown && (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="预览"
          tooltip="打开 Markdown 预览"
          shortcut="markdown-preview"
          onClick={() => actions.openMarkdownPreview(tab.path, groupId, tab.id)}
        >
          <Eye className="size-3.5" />
        </Button>
      )}
      {mode === 'changes' && (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={options.split ? '切换为行内差异' : '切换为并排差异'}
          onClick={() => toggle('split')}
        >
          {options.split ? <Rows2 /> : <Columns2 />}
        </Button>
      )}
      {mode === 'changes' && (
        <>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="上一个更改"
            shortcut="previous-change"
            disabled={!navigation}
            onClick={() => navigation?.go('previous')}
          >
            <ArrowUp />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="下一个更改"
            shortcut="next-change"
            disabled={!navigation}
            onClick={() => navigation?.go('next')}
          >
            <ArrowDown />
          </Button>
        </>
      )}
      {markdown ? (
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>
            <div className="flex shrink-0" data-testid="markdown-view-switcher">
              {views}
            </div>
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className="work-menu z-[90] min-w-44 text-xs">
              <ContextMenu.Label className="text-muted-foreground block px-2 py-1.5 text-[11px]">
                默认 Markdown 视图
              </ContextMenu.Label>
              <ContextMenu.RadioGroup
                value={settings.markdown}
                onValueChange={(v) => {
                  const next = v === 'source' ? 'source' : 'rich';
                  updateEditorPreferences({ markdown: next });
                  actions.setEditorMode(tab.id, next);
                }}
              >
                {(['source', 'rich'] as const).map((id) => (
                  <ContextMenu.RadioItem
                    key={id}
                    value={id}
                    className="focus:bg-accent relative flex items-center rounded-sm py-1.5 pr-2 pl-7 outline-none"
                  >
                    <ContextMenu.ItemIndicator className="absolute left-2">
                      <Check className="size-3.5" />
                    </ContextMenu.ItemIndicator>
                    {modes[id].label}
                  </ContextMenu.RadioItem>
                ))}
              </ContextMenu.RadioGroup>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : columns.length > 1 ? (
        views
      ) : null}
      {structured && mode === 'rich' ? null : menu}
    </>
  );
}

function ChangesEditor(props: BodyProps) {
  const { shell } = useShell();
  const {
    tab: { projectPath, path },
  } = props;
  const read = useCallback(
    (signal: AbortSignal) => AppService.readEditorBase.with({ signal })(projectPath, path),
    [projectPath, path],
  );
  const scope = JSON.stringify([projectPath, path]);
  const result = useGitRead(true, read, shell.workspace.branchVersion, scope);
  const [lastBase, retainBase] = useState({ scope, value: result.value });
  if (result.value !== undefined && (lastBase.scope !== scope || lastBase.value !== result.value))
    retainBase({ scope, value: result.value });
  const original = result.value ?? (lastBase.scope === scope ? lastBase.value : undefined);
  const error = result.error ? (
    <p role="alert" className="text-muted-foreground p-4 text-xs">
      {result.error}
    </p>
  ) : null;
  if (original === undefined) return error ?? <Loading />;
  return (
    <>
      {error}
      <Source {...props} original={original} />
    </>
  );
}
function Loading() {
  return (
    <div role="status" className="text-muted-foreground p-4 text-xs">
      正在加载编辑器…
    </div>
  );
}
export function WorkspaceEditorBody(props: BodyProps) {
  const { shell, actions } = useShell();
  const { tab } = props;
  const { mode, structured } = useEditorMode(tab);
  const log = useRef<HTMLTextAreaElement>(null);
  const [override, setOverride] = useState<string>();
  const linked = editorSource(shell.root, tab);
  const content = linked.draft ?? linked.content;
  const size = useMemo(() => (mode === 'rich' && !structured ? richMarkdownSize(content) : 'rich'), [mode, structured, content]);
  if (tab.sessionLog)
    return (
      <WorkspaceTextEditor
        editorRef={log}
        readOnly
        content={content}
        revealLocation={tab.revealLocation}
        onReveal={(location) => actions.finishFileReveal(tab.id, location)}
        onChange={() => {}}
      />
    );
  return (
    <Suspense fallback={<Loading />}>
      {structured && mode === 'rich' ? (
        structured === 'table' ? (
          <TableDocument tab={tab} content={content} readOnly={props.readOnly} />
        ) : structured === 'notebook' ? (
          <NotebookDocument tab={tab} content={content} readOnly={props.readOnly} />
        ) : (
          <VectorDocument tab={tab} content={content} diagram={structured === 'diagram'} />
        )
      ) : size === 'source' || (size !== 'rich' && override !== tab.id) ? (
        <>
          <div className="border-border/60 bg-muted/40 text-muted-foreground flex items-center gap-3 border-b px-3 py-2 text-xs">
            <span className="min-w-0 flex-1">
              {size === 'dense'
                ? '文件段落较多，富文本加载可能较慢，已用源码模式打开'
                : size === 'source'
                  ? '文件超过 1 MiB，仅支持源码编辑'
                  : '文件超过 600 KiB，已用源码模式打开'}
            </span>
            {size !== 'source' && (
              <Button type="button" variant="outline" size="xs" onClick={() => setOverride(tab.id)}>
                仍然打开
              </Button>
            )}
          </div>
          <Source {...props} />
        </>
      ) : mode === 'rich' || mode === 'preview' ? (
        <MarkdownDocument {...props} source={linked} content={content} preview={mode === 'preview'} />
      ) : mode === 'changes' ? (
        <ChangesEditor {...props} />
      ) : (
        <Source {...props} />
      )}
    </Suspense>
  );
}
