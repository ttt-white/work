import { useConfirm } from '../shared/confirm';
import {
  ArrowUp,
  ChevronRight,
  File,
  FileQuestion,
  Folder,
  RefreshCw,
  Save,
  Search,
  X,
  Star,
  History,
  Ellipsis,
} from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceDocument, WorkspaceFileEntry, WorkspaceSearchMatch, WorkspaceSearchResult } from '../../../mygo';
import { sortEntries, fileScopeOf } from '../../features/files/lib/workspace-files';
import { Answer } from '../chat/answer';
import { message, UnknownOutcome } from '../connection/client';
import { ConflictReview } from './file-review';
import { MobileList, useLongPress } from '../shared/mobile-list';
import { CopyButton } from '../shared/patch';
import { HideKeyboard, State, Sheet } from '../shared/ui';
import { basename, goesToTrash, useAction } from '../shared/helpers';
import type { PaneProps } from '../workbench';

type Document = {
  workspace: ReturnType<typeof fileScopeOf>;
  path: string;
  doc: WorkspaceDocument;
  text: string;
  hit?: WorkspaceSearchMatch;
};
export function Files({
  workspace,
  call,
  connected,
  visible,
  host,
  dirty,
  refresh,
  afterDiscard,
  shelf,
  saveShelf,
  backAction,
}: PaneProps) {
  const [library, setLibrary] = useState(false);
  const [menu, setMenu] = useState('');
  const [line, setLine] = useState('');
  const [conflict, setConflict] = useState<string>();
  const [compare, setCompare] = useState(false);
  const longPress = useLongPress<string>(setMenu);
  const scroll = useRef<HTMLDivElement>(null);
  const [folder, setFolder] = useState('');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>();
  const [file, setFile] = useState<Document>();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WorkspaceSearchResult>();
  const [preview, setPreview] = useState(false);
  const searchVersion = useRef(0);
  const editor = useRef<HTMLTextAreaElement>(null);
  const hit = file?.hit;
  useLayoutEffect(() => {
    const element = editor.current;
    if (!element || !hit || hit.kind !== 'content' || !visible || preview) return;
    const text = element.value;
    let offset = 0;
    for (let i = 1; i < hit.line; i++) {
      offset = text.indexOf('\n', offset) + 1;
      if (!offset) return;
    }
    offset += hit.column - 1;
    const match = hit.preview.slice(hit.previewStart, hit.previewStart + hit.previewLength);
    if (text.slice(offset, offset + match.length) !== match) return;
    element.setSelectionRange(offset, offset + match.length);
    const height = Number.parseFloat(getComputedStyle(element).lineHeight);
    element.scrollTop = Math.max(0, (hit.line - 1) * height - element.clientHeight / 3);
  }, [hit, visible, preview]);
  const [revision, setRevision] = useState(0);
  const { busy, run, notice, setError, error } = useAction();
  const path = workspace.path;
  const confirmAction = useConfirm(call);
  const activeCall = useRef(call);
  useLayoutEffect(() => {
    activeCall.current = call;
    searchVersion.current++;
  }, [call]);
  const favorite = (name: string) => shelf.favorites.includes(name);
  const toggleStar = (name: string) =>
    saveShelf({
      ...shelf,
      favorites: favorite(name) ? shelf.favorites.filter((f) => f !== name) : [name, ...shelf.favorites].slice(0, 100),
    });
  const original = file?.doc.content;
  const changed = !!file && file.text !== original;

  const reload = useCallback(() => setRevision((x) => x + 1), []);
  useEffect(() => {
    if (!connected || !visible || file) return;
    let current = true;
    void call('listWorkspaceDirectory', path, folder).then(
      (rows) => {
        if (current) {
          setEntries(sortEntries(rows));
          setError('');
        }
      },
      (e) => {
        if (current) setError(message(e));
      },
    );
    return () => {
      current = false;
    };
  }, [folder, call, path, connected, visible, file, revision, host.generation, setError]);
  const read = (name: string, hit?: WorkspaceSearchMatch) =>
    void run(async () => {
      if (
        changed &&
        !(await confirmAction('从主机重新读取将放弃未保存的修改，确定继续？', {
          title: '重新读取文件',
          confirmLabel: '放弃并读取',
          destructive: true,
        }))
      )
        return;
      const doc = await call('readEditorDocument', path, name, '');
      if (activeCall.current !== call) return;
      setPreview(false);
      setLibrary(false);
      setLine('');
      setConflict(undefined);
      saveShelf({ ...shelf, recent: [name, ...shelf.recent.filter((item) => item !== name)].slice(0, 20) });
      setFile({ workspace: fileScopeOf(workspace), path: name, doc, text: doc.content, ...(hit ? { hit } : {}) });
      dirty(false);
    });
  const menuView = menu && (
    <Sheet title={basename(menu)} close={() => setMenu('')}>
      <p className="hint">{menu}</p>
      <div className="flex flex-wrap justify-between">
        <button
          className="quiet"
          onClick={() => {
            toggleStar(menu);
            setMenu('');
          }}
        >
          <Star size={16} />
          {favorite(menu) ? '取消收藏' : '收藏文件'}
        </button>
        <CopyButton text={menu} label="复制路径" />
        {!file && (
          <button
            className="quiet"
            disabled={busy || !connected}
            onClick={() => {
              setMenu('');
              read(menu);
            }}
          >
            打开文件
          </button>
        )}
      </div>
      {file && (file.doc.kind === 'text' || file.doc.kind === 'excerpt') && (
        <form
          className="mt-2 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const target = Number(line);
            const text = file.text.replaceAll('\r\n', '\n');
            if (!Number.isInteger(target) || target < 1 || target > text.split('\n').length) return;
            let offset = 0;
            for (let i = 1; i < target; i++) offset = text.indexOf('\n', offset) + 1;
            setPreview(false);
            setMenu('');
            requestAnimationFrame(() => {
              const el = editor.current;
              if (!el) return;
              el.focus();
              el.setSelectionRange(offset, offset);
              el.scrollTop = Math.max(0, (target - 2) * Number.parseFloat(getComputedStyle(el).lineHeight));
            });
          }}
        >
          <input
            className="field flex-1"
            aria-label="目标行号"
            type="number"
            min={1}
            max={file.text.split('\n').length}
            required
            placeholder="行号"
            inputMode="numeric"
            value={line}
            onChange={(e) => setLine(e.target.value)}
          />
          <button type="submit" className="quiet">
            跳转到行
          </button>
        </form>
      )}
    </Sheet>
  );
  function save() {
    if (!file || !changed || !connected || busy) return;
    const captured = file;
    void run(async () => {
      let version: string;
      try {
        version = await call(
          'saveEditorText',
          { workspace: captured.workspace, identity: captured.doc.identity ?? '' },
          captured.path,
          captured.doc.content,
          captured.text,
        );
      } catch (e) {
        const disk = await call('readEditorDocument', path, captured.path, '').catch(() => undefined);
        if (
          e instanceof UnknownOutcome &&
          disk?.kind === 'text' &&
          disk.identity === captured.doc.identity &&
          disk.content === captured.text
        )
          version = disk.version;
        else {
          if (activeCall.current === call && disk?.kind === 'text' && disk.content !== captured.doc.content)
            setConflict(disk.content);
          throw e;
        }
      }
      if (activeCall.current !== call) return;
      setConflict(undefined);
      setFile({ ...captured, doc: { ...captured.doc, content: captured.text, version } });
      dirty(false);
      void refresh();
    });
  }
  const move = (target: string) => {
    if (scroll.current) scroll.current.scrollTop = 0;
    setEntries(undefined);
    setResults(undefined);
    setQuery('');
    setError('');
    setFolder(target);
  };
  const clear = () => {
    searchVersion.current++;
    setResults(undefined);
    setQuery('');
    setError('');
  };
  // A hidden editor stays mounted while Git operates on the same files.
  // A local draft must not be replaced with the restored copy from disk.
  useImperativeHandle(afterDiscard, () => (discarded) => {
    searchVersion.current++;
    setResults(undefined);
    const affected = discarded.find((row) => row.path === file?.path);
    if (!file || !affected) return;
    if (changed || busy) {
      setError('主机上的文件已还原或移除。手机草稿仍在，请先复制内容，再重新读取文件。');
      return;
    }
    setFile(undefined);
    if (!goesToTrash(affected)) read(file.path);
  });
  const closeFile = async () => {
    if (
      busy ||
      (changed &&
        !(await confirmAction('放弃未保存的修改？', { title: '关闭文件', confirmLabel: '放弃修改', destructive: true })))
    )
      return;
    dirty(false);
    setFile(undefined);
    setConflict(undefined);
    setError('');
  };
  useImperativeHandle(backAction, () => () => {
    if (busy) return true;
    if (file) closeFile();
    else if (results || query) clear();
    else if (folder) move(folder.split('/').slice(0, -1).join('/'));
    else return false;
    return true;
  });
  if (file) {
    const { doc } = file;
    const editable = doc.kind === 'text' && !doc.linked;
    const text = doc.kind === 'text' || doc.kind === 'excerpt';
    return (
      <>
        <div className="flex shrink-0 items-center gap-1 border-b px-2">
          <HideKeyboard />
          <button className="icon" disabled={busy} aria-label="关闭文件" onClick={closeFile}>
            <X size={19} />
          </button>
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={file.path}>
            {changed ? '● ' : ''}
            {basename(file.path)}
          </span>
          <button aria-label="文件操作" className="icon" onClick={() => setMenu(file.path)}>
            <Ellipsis size={17} />
          </button>
          {text && /\.(md|markdown|mdx)$/i.test(file.path) && (
            <button className="quiet" disabled={busy} onClick={() => setPreview(!preview)}>
              {preview ? '源码' : '预览'}
            </button>
          )}
          <button
            className="icon text-sub"
            disabled={busy || !connected}
            aria-label="重新读取文件"
            onClick={() => read(file.path)}
          >
            <RefreshCw size={16} />
          </button>
          {editable && (
            <button className="quiet" disabled={busy || !connected || !changed} onClick={save}>
              <Save size={16} />
              保存
            </button>
          )}
        </div>
        {notice}
        {menuView}
        {conflict !== undefined && (
          <button className="quiet" onClick={() => setCompare(true)}>
            对照电脑版本与草稿
          </button>
        )}
        {compare && conflict !== undefined && (
          <ConflictReview disk={conflict} draft={file.text} close={() => setCompare(false)} />
        )}
        {text && !editable && (
          <p className="hint px-4 py-2">{doc.kind === 'excerpt' ? '文件较大，仅显示部分内容' : '链接文件仅供预览'}</p>
        )}
        {preview ? (
          <div className="scroll px-4 py-3 text-base leading-relaxed" aria-label="Markdown 预览">
            <Answer text={file.text} />
          </div>
        ) : text ? (
          <textarea
            ref={editor}
            className="scroll w-full resize-none p-4 font-mono text-base leading-relaxed whitespace-pre [tab-size:2] outline-offset-[-2px]"
            aria-label="文件内容"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            wrap="off"
            readOnly={busy || !editable}
            value={file.text}
            onChange={(e) => {
              const next = e.target.value;
              const value =
                doc.content.includes('\r\n') && !doc.content.replaceAll('\r\n', '').includes('\n')
                  ? next.replaceAll('\n', '\r\n')
                  : next;
              dirty(value !== doc.content);
              setFile({ ...file, doc, text: value });
            }}
          />
        ) : doc.kind === 'image' && doc.content.startsWith('data:image/') ? (
          <div className="scroll grid place-items-center p-3">
            <img alt={file.path} src={doc.content} className="max-w-full rounded-xl" />
          </div>
        ) : (
          <State icon={FileQuestion} title="无法预览此文件">
            {doc.kind === 'oversized' ? '文件过大，请在电脑端打开。' : '请在电脑端打开此类型的文件。'}
          </State>
        )}
        <p className="text-sub shrink-0 truncate border-t px-4 py-1.5 text-[0.6875rem]" role="status">
          {changed ? '未保存 · ' : editable ? '已同步 · ' : '只读 · '}
          {file.path}
          {file.hit?.line ? ' · 第 ' + file.hit.line + ' 行' : ''}
        </p>
      </>
    );
  }
  return (
    <>
      <form
        className="mobile-search bg-panel mx-4 mt-3 flex items-center gap-2 rounded-xl pl-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim() && connected)
            void run(async () => {
              const version = ++searchVersion.current;
              const next = await call('searchWorkspaceContent', path, query.trim());
              if (searchVersion.current === version) {
                if (scroll.current) scroll.current.scrollTop = 0;
                setResults(next);
              }
            });
        }}
      >
        <HideKeyboard />
        <Search size={17} className="text-muted" />
        <input
          className="min-h-11 flex-1 bg-transparent text-base"
          aria-label="搜索项目"
          autoCapitalize="off"
          placeholder="搜索项目内容"
          value={query}
          onChange={(e) => {
            searchVersion.current++;
            setQuery(e.target.value);
            setResults(undefined);
          }}
        />
        {query && (
          <button type="button" onClick={clear} className="icon text-sub" aria-label="清空搜索">
            <X size={17} />
          </button>
        )}
        <button type="submit" className="quiet pr-3" disabled={busy || !connected || !query.trim()}>
          搜索
        </button>
      </form>
      <div className="flex shrink-0 items-center gap-1 px-3">
        {folder && !results && (
          <button
            className="icon -ml-2"
            aria-label="上一级"
            disabled={busy}
            onClick={() => move(folder.split('/').slice(0, -1).join('/'))}
          >
            <ArrowUp size={17} />
          </button>
        )}
        <span className="text-sub flex-1 truncate text-sm">
          {results ? `${results.matches.length} 个匹配项${results.truncated ? '（部分）' : ''}` : folder || basename(path)}
        </span>
        <button className="icon text-sub" aria-label="最近打开与收藏" onClick={() => setLibrary(true)}>
          <History size={17} />
        </button>
        <button
          className="icon text-sub"
          disabled={busy || !connected}
          aria-label="刷新目录"
          onClick={() => {
            clear();
            reload();
          }}
        >
          <RefreshCw size={16} className={busy ? 'animate-spin' : ''} />
        </button>
      </div>
      {notice}
      {menuView}
      {library && (
        <Sheet title="最近打开与收藏" close={() => setLibrary(false)}>
          <p className="hint">仅在本页保留当前项目的记录。长按文件可收藏。</p>
          {(['favorites', 'recent'] as const).map((key) => (
            <div key={key}>
              <h3 className="section">{key === 'favorites' ? '项目收藏' : '最近打开'}</h3>
              {shelf[key].length ? (
                <div className="grouped">
                  {shelf[key].map((name) => (
                    <div key={name} className="flex items-center gap-2">
                      <button
                        className="row flex-1 text-sm wrap-anywhere"
                        disabled={!connected || busy}
                        onClick={() => read(name)}
                      >
                        {name}
                      </button>
                      <button
                        className="icon text-accent"
                        aria-label={(favorite(name) ? '取消收藏 ' : '收藏 ') + name}
                        onClick={() => toggleStar(name)}
                      >
                        <Star fill={favorite(name) ? 'currentColor' : 'none'} size={17} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">暂无文件</p>
              )}
            </div>
          ))}
          {notice}
        </Sheet>
      )}
      <div className="scroll px-4" aria-busy={busy} ref={scroll}>
        {results ? (
          <MobileList items={results.matches} scroll={scroll} label="搜索结果" height={65}>
            {(hit, i) => (
              <button
                {...longPress(hit.path)}
                key={hit.path + ':' + hit.line + ':' + i}
                className="block min-h-14 w-full py-3 text-left"
                disabled={!connected || busy}
                onClick={() => read(hit.path, hit)}
              >
                <span className="block truncate text-sm font-medium">
                  {hit.path}
                  {hit.line > 0 ? ' · ' + hit.line : ''}
                </span>
                <span className="text-sub mt-1 block truncate font-mono text-xs">
                  {hit.preview.slice(0, hit.previewStart)}
                  <mark className="text-ink rounded bg-amber-400/40">
                    {hit.preview.slice(hit.previewStart, hit.previewStart + hit.previewLength)}
                  </mark>
                  {hit.preview.slice(hit.previewStart + hit.previewLength)}
                </span>
              </button>
            )}
          </MobileList>
        ) : entries?.length ? (
          <MobileList items={entries} scroll={scroll} label="目录内容" height={49}>
            {(entry) => (
              <button
                {...(!entry.directory && !entry.symlink ? longPress(entry.path) : {})}
                key={entry.path}
                className="row min-h-12 px-0"
                disabled={busy || !connected || entry.symlink}
                onClick={() => (entry.directory ? move(entry.path) : read(entry.path))}
              >
                {entry.directory ? <Folder size={19} className="text-accent" /> : <File size={18} className="text-sub" />}
                <span className={`flex-1 truncate text-base ${entry.ignored ? 'text-sub' : ''}`}>{basename(entry.path)}</span>
                {entry.symlink ? (
                  <span className="text-muted text-xs">链接</span>
                ) : entry.directory ? (
                  <ChevronRight size={16} className="text-muted" />
                ) : null}
              </button>
            )}
          </MobileList>
        ) : entries ? (
          <State icon={Folder} title="空文件夹" />
        ) : !error && connected ? (
          <State title="正在读取文件…" />
        ) : null}
      </div>
    </>
  );
}
