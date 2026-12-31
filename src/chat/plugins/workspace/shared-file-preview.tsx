import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { FileTabState } from '../../store';
import { isMarkdown } from '../../features/files/lib/workspace-files';
import { WorkspaceFilePreview } from '../../features/files/components/workspace-file-preview';
import { Button } from '../../ui/button';
import { SelectField } from '../../ui/select';
import { usePlugins } from '../client';
import { pluginRef } from '../model';
import { builtinPreview, chooseRenderer, providerKey, rendererChoices, type PreviewFile } from './preview-model';

const Provider = lazy(() => import('./preview-frame').then((m) => ({ default: m.PreviewFrame })));
const Source = lazy(() => import('../../features/editor/components/monaco-source-editor'));
const Markdown = lazy(() => import('../../features/markdown/components/markdown').then((m) => ({ default: m.PreviewMarkdown })));
const loading = (
  <div role="status" className="file-pane-status">
    正在加载预览…
  </div>
);

function preferenceKey(name: string) {
  const suffix = name.match(/\.[^.]+$/)?.[0]?.toLowerCase();
  return suffix && 'work.filePreview.provider:' + suffix;
}
function preferred(name: string) {
  const key = preferenceKey(name);
  try {
    return key ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

type Props = { file: PreviewFile; tab?: FileTabState };
export function SharedFilePreview({ file, tab }: Props) {
  const [checked, setChecked] = useState<{ file: PreviewFile; ok: boolean }>();
  useEffect(() => {
    if (!file.validate) return;
    const controller = new AbortController();
    void file.validate(controller.signal).then(
      () => {
        if (!controller.signal.aborted) setChecked({ file, ok: true });
      },
      () => {
        if (!controller.signal.aborted) setChecked({ file, ok: false });
      },
    );
    return () => controller.abort();
  }, [file]);
  if (file.validate) {
    if (checked?.file !== file) return loading;
    if (!checked.ok)
      return (
        <div role="alert" className="file-pane-status">
          文件或权限已变更，请重新打开
        </div>
      );
  }
  return (
    <Suspense fallback={loading}>
      <PreviewContent
        key={JSON.stringify([file.project, file.path, file.name, file.doc.version])}
        file={file}
        {...(tab && { tab })}
      />
    </Suspense>
  );
}

function PreviewContent({ file, tab }: Props) {
  const { snapshot } = usePlugins();
  const { doc, name } = file;
  const editorRef = useRef<HTMLElement | null>(null);
  const view = useMemo<FileTabState>(
    () =>
      tab && doc.kind !== 'text'
        ? tab
        : {
            id: crypto.randomUUID(),
            kind: 'file',
            title: name,
            path: file.path ?? name,
            projectPath: file.project ?? '',
            readOnly: true,
            linked: true,
            content: doc.content,
            status: 'ready',
            error: '',
          },
    [tab, file, doc, name],
  );
  const [preference, setPreference] = useState(() => preferred(name));
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const [unsupported, setUnsupported] = useState(false);
  const choices = rendererChoices(snapshot, file);
  const builtin = builtinPreview(doc.kind) && !unsupported;
  const current = chooseRenderer(choices, builtin, preference);
  const selected = typeof current === 'string' ? current : providerKey(current);
  const release = typeof current === 'string' ? '' : selected + '@' + current.manifest.hash;
  const problem = failure?.id === release ? failure.message : null;
  const choose = (value: string) => {
    setPreference(value);
    setFailure(undefined);
    const key = preferenceKey(name);
    try {
      if (key) localStorage.setItem(key, value);
    } catch {
      /* Keep this view's selection. */
    }
  };
  const display = () => {
    if (current === 'choose')
      return (
        <div role="status" className="file-pane-status">
          请选择用于此格式的预览器
        </div>
      );
    if (typeof current !== 'string' && snapshot && !problem) {
      return (
        <Provider
          key={release}
          file={file}
          provider={current}
          scope={pluginRef(snapshot, current.manifest)}
          failed={(message) => setFailure({ id: release, message })}
        />
      );
    }
    if (problem && !builtin) return null;
    if (doc.kind === 'text')
      return isMarkdown(name) ? (
        <Markdown content={doc.content} />
      ) : (
        <Source tab={view} editorRef={editorRef} groupId="" readOnly />
      );
    return <WorkspaceFilePreview tab={view} document={doc} suggest={!doc.linked} onUnsupported={() => setUnsupported(true)} />;
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-file-preview={name}>
      {choices.length > 0 && (builtin || choices.length > 1) && (
        <div className="work-pane-tools flex shrink-0 items-center justify-end gap-2 border-b border-(--work-divider) py-1 text-xs">
          <SelectField
            label="此格式的默认预览器"
            value={selected}
            placeholder="选择预览器"
            change={choose}
            options={[
              ...(builtin ? [{ value: 'builtin', label: 'Work 内置预览' }] : []),
              ...choices.map((ext) => ({ value: providerKey(ext), label: ext.manifest.name + ' · ' + ext.item.title })),
            ]}
          />
        </div>
      )}
      {problem && (
        <div role="alert" className="text-muted-foreground flex items-center justify-center gap-2 p-3 text-xs">
          <span className="min-w-0 wrap-anywhere">
            {problem}
            {builtin ? ' · 已切换到内置预览' : ''}
          </span>
          <Button size="xs" variant="outline" onClick={() => setFailure(undefined)}>
            重试
          </Button>
        </div>
      )}
      {display()}
    </div>
  );
}
