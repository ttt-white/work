import { useConfirm } from '../shared/confirm';
import { ChevronDown, LoaderCircle, RefreshCw, Sparkles, Square, Undo2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { FileChange, Workspace } from '../../../mygo';
import { AGENT_NAMES } from '../../data';
import { checkedCommitVersion } from '../../features/source-control/lib/git-stage';
import { commitAgents, defaultPrompt, isCommitAgent, type CommitAgent } from '../../features/source-control/lib/commit-recipe';
import { message, type Call } from '../connection/client';
import { useAction } from '../shared/helpers';
import { HideKeyboard, Sheet } from '../shared/ui';
import type { PaneProps } from '../workbench';

type Revision = Pick<Workspace, 'branch' | 'detached' | 'indexVersion'>;
export type CommitSelection = Revision & { path: string; files: FileChange[] };

function sameRevision(a: Revision, b: Revision) {
  return !!a.indexVersion && a.branch === b.branch && a.detached === b.detached && a.indexVersion === b.indexVersion;
}

// Like the draft itself, remember its origin across sheet closes in this project.
export type CommitAssistant = {
  agent?: CommitAgent;
  generated?: Revision & { text: string; previous: string };
};

type Props = {
  pane: PaneProps;
  selection: CommitSelection;
  assistant: CommitAssistant;
  setAssistant: (next: CommitAssistant) => void;
  close: (error?: string) => void;
};

export function CommitSheet({ pane, selection, assistant, setAssistant, close }: Props) {
  const { catalog, client, host, connected, call, update, draft, refresh } = pane;
  const { agent, generated } = assistant;
  const confirmAction = useConfirm(call);
  const clearGenerated = () => {
    if (generated) setAssistant(agent ? { agent } : {});
  };
  const { busy, run, notice, setError } = useAction();
  const [summary, setSummary] = draft('git');
  const [generating, setGenerating] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const agents = commitAgents.filter((id) => catalog.models?.some((model) => model.agent === id));
  const selected = agent && agents.includes(agent) ? agent : agents[0];
  const last = generated?.text === summary ? generated : undefined;
  const outdated = !!last && !sameRevision(last, selection);
  const disabled = busy || !connected || !selection.files.length;

  // Cancellation also reaches the host CLI. A late result must never cross a
  // disconnect, a newly opened sheet, or the user's own edits.
  useLayoutEffect(() => {
    const stop = () => pending.current?.abort();
    window.addEventListener('offline', stop);
    return () => {
      window.removeEventListener('offline', stop);
      stop();
    };
  }, [connected, host.generation]);

  // A reconnect can change workspace props underneath a confirmation sheet.
  // Compare both generation and submission with the original reviewed index.
  async function checkSelection(request: Call, signal?: AbortSignal) {
    const latest = await request('workspace', '');
    signal?.throwIfAborted();
    if (
      latest.path !== selection.path ||
      !sameRevision(latest, selection) ||
      JSON.stringify(latest.changes.filter((file) => file.staged)) !== JSON.stringify(selection.files)
    ) {
      if (latest.path === selection.path) update(latest);
      close('暂存区或分支已变化，请重新核对后再试');
      return false;
    }
    return true;
  }

  async function generate() {
    if (!selected || disabled || pending.current) return;
    if (
      summary.trim() &&
      !last &&
      !(await confirmAction('用 AI 生成的提交说明替换当前草稿？停止或生成失败时会保留原文。', {
        title: '生成提交说明',
        confirmLabel: '生成并替换',
      }))
    )
      return;
    setError('');
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setGenerating(true);
    const request = client.call(host.device.id, host.generation, signal);
    try {
      if (!(await checkSelection(request, signal))) return;
      const text = await request('generateCommitMessage', selection.path, selection.branch, {
        agent: selected,
        agentArgs: '',
        prompt: defaultPrompt,
      });
      if (!text.trim()) throw new Error('AI 没有返回提交说明，请重试或手动填写。');
      if (!(await checkSelection(request, signal)) || signal.aborted) return;
      setSummary(text, summary);
      const { branch, detached, indexVersion = '' } = selection;
      setAssistant({ agent: selected, generated: { text, previous: last?.previous ?? summary, branch, detached, indexVersion } });
    } catch (error) {
      if (!signal.aborted) setError(message(error));
    } finally {
      pending.current = null;
      setGenerating(false);
    }
  }

  function commit() {
    if (disabled || outdated || pending.current || !summary.trim()) return;
    void run(async () => {
      if (!(await checkSelection(call))) return;
      try {
        const version = checkedCommitVersion(selection.files, selection.indexVersion);
        update(await call('commitChanges', selection.path, summary.trim(), version));
      } catch (error) {
        close(message(error));
        void refresh();
        return;
      }
      setSummary('', summary);
      clearGenerated();
      close();
      void refresh();
    });
  }

  return (
    <Sheet
      title="确认提交"
      close={() => {
        if (!busy) close();
      }}
    >
      <p className="hint mb-2">
        {selection.branch || '当前分支'} · 已暂存 {selection.files.length} 个文件，提交后不会推送。
      </p>
      <ul className="bg-panel mb-2 max-h-28 overflow-auto rounded-xl px-3 py-2 font-mono text-xs leading-5 break-all">
        {selection.files.map((file) => (
          <li key={file.path}>{file.path}</li>
        ))}
      </ul>
      <div className="flex min-h-11 flex-wrap items-center gap-x-2">
        <span className="mr-auto text-sm font-medium">提交说明</span>
        <HideKeyboard />
        {selected && (
          <label className="text-sub relative flex min-h-11 items-center gap-1 text-sm">
            {AGENT_NAMES[selected]}
            {agents.length > 1 && (
              <>
                <ChevronDown size={15} />
                <select
                  className="absolute inset-0 w-full opacity-0"
                  aria-label="提交信息智能体"
                  disabled={disabled || generating}
                  value={selected}
                  onChange={(event) => {
                    const id = event.target.value;
                    if (isCommitAgent(id)) setAssistant({ ...assistant, agent: id });
                    setError('');
                  }}
                >
                  {agents.map((id) => (
                    <option key={id} value={id}>
                      {AGENT_NAMES[id]}
                    </option>
                  ))}
                </select>
              </>
            )}
          </label>
        )}
        {generating ? (
          <button className="quiet text-bad -mr-2" onClick={() => pending.current?.abort()}>
            <Square size={13} fill="currentColor" /> 停止生成
          </button>
        ) : (
          <button className="quiet -mr-2" disabled={disabled || !selected} onClick={() => void generate()}>
            <Sparkles size={16} /> {last ? '重新生成' : 'AI 生成'}
          </button>
        )}
      </div>
      <textarea
        className="field min-h-28 resize-none"
        aria-label="提交说明"
        placeholder="例如 fix(git): 修复分支切换失败"
        rows={4}
        value={summary}
        readOnly={busy}
        onChange={(e) => {
          pending.current?.abort();
          clearGenerated();
          setError('');
          setSummary(e.target.value);
        }}
      />
      <div className="text-sub flex min-h-11 items-center gap-1 text-xs leading-5" role="status">
        {!connected ? (
          '主机离线，重连前请保留草稿。'
        ) : generating ? (
          <>
            <LoaderCircle size={15} className="motion-safe:animate-spin" />
            正在根据已暂存的更改生成…
          </>
        ) : !catalog.models ? (
          '正在读取主机上的智能体…'
        ) : !selected ? (
          <>
            <span className="min-w-0 flex-1 wrap-anywhere">{catalog.error || '请在主机上配置 Claude、Codex 或 Pi。'}</span>
            <button className="quiet -mr-2" disabled={busy} onClick={catalog.reload}>
              <RefreshCw size={14} />
              重试
            </button>
          </>
        ) : last ? (
          <>
            <span className={outdated ? 'text-bad flex-1' : 'flex-1'}>
              {outdated ? '暂存区或分支已变化，请修改说明或重新生成。' : '已生成，请核对后提交。'}
            </span>
            <button
              className="quiet -mr-2"
              disabled={busy}
              onClick={() => {
                setSummary(last.previous, summary);
                clearGenerated();
              }}
            >
              <Undo2 size={15} />
              撤销生成
            </button>
          </>
        ) : (
          '生成时，主机会把已暂存的更改发给所选 AI。'
        )}
      </div>
      {notice}
      <button className="action mt-1" disabled={!summary.trim() || disabled || generating || outdated} onClick={commit}>
        {busy && <LoaderCircle size={16} className="motion-safe:animate-spin" />}
        确认提交
      </button>
    </Sheet>
  );
}
