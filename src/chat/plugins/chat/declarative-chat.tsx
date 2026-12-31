import { ChatProcedure, ChatMessageExtras } from './chat-message';
import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Channel } from 'mygo-runtime';
import { BookOpen, RotateCcw, Settings2, Trash2 } from 'lucide-react';
import type {
  ChatProviderInput,
  ChatProviderState,
  DeclarativeChatView,
  JSONValue,
  WorkChatReplyTarget,
} from '../../../../packages/plugin-sdk/src/sdk';
import { PluginService, type PluginRequest } from '../../../mygo';
import { ChatPane } from '../../features/chat/components/chat-pane';
import { ChatExtensionContext } from '../../features/chat/lib/chat-extension';
import { ExternalChat } from '../../store';
import { useExternalChat } from './external-chat';
import { ChatConfiguration } from './chat-configuration';
import type { ChatMessage } from '../../types';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui/sheet';
import { SelectField } from '../../ui/select';
import { PanelLoading } from '../../ui/panel-loading';
import {
  acceptsChatEvent,
  chatHistory,
  chatReplyText,
  readChatReply,
  readChatMemory,
  recentChatLimit,
  type PluginChatTurn,
} from './chat-session';
import { getPlugins, pluginError, requestPlugin, usePlugins } from '../client';
import { Frame, type PanelRenderProps } from '../panels/panel-loader';
import { featureEnabled, hasGrant } from '../model';
import { callPanel, subscribePanel } from '../panels/panel-host';
import { usePageRetention } from '../panels/page-lifecycle';
import { useApproval } from '../workspace/review';
import { usePluginModelPicker } from './model-picker';
import { maxPageState } from '../panels/page-memory';
import { panelDraft } from '../panels/panel-task';
import type { PreviewFile } from '../workspace/preview-model';

const SharedFilePreview = lazy(() => import('../workspace/shared-file-preview').then((m) => ({ default: m.SharedFilePreview })));

type Props = PanelRenderProps & { view: DeclarativeChatView };
type Active = { lastSequence?: number; id: string; ctrl: AbortController; modelRequest?: string };

export default function DeclarativeChat(props: Props) {
  const { scope, extension, page, lifecycle, view } = props;
  const saved = useMemo(() => readChatMemory(lifecycle?.state.get()), [lifecycle?.state.key]);
  const [instance, setInstance] = useState(() => crypto.randomUUID());
  const [connected, setConnected] = useState(false);
  const [configuration, setConfiguration] = useState<ChatProviderState>();
  const [controls, setControls] = useState<Record<string, string>>(saved.controls);
  const [turns, setTurns] = useState<PluginChatTurn[]>(saved.turns);
  const [draft, setDraft] = useState(saved.draft);
  const [replyTarget, setReplyTarget] = useState<WorkChatReplyTarget | null>(null);
  const [configuring, setConfiguring] = useState(true);
  const configurations = useRef<ChatConfiguration | null>(null);
  const configurationReady = useRef(false);
  const modelPickerGeneration = useRef(0);
  const [problem, setProblem] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<{ title: string; content: string } | { title: string; file: PreviewFile }>();
  const previewGeneration = useRef(0);
  const configurationRef = useRef<ChatProviderState | undefined>(saved.revision ? { revision: saved.revision } : undefined);
  const frame = useRef<AbortController | null>(null),
    active = useRef<Active | null>(null);
  const visible = usePageRetention(lifecycle, connected);
  const visibility = useRef(visible);
  visibility.current = visible;
  const surface = page ? 'leftSidebar' : 'panels';
  useEffect(() => {
    if (!lifecycle) return;
    const retained = turns.map((turn) => ({ ...turn, phase: turn.phase === 'working' ? 'stopped' : turn.phase }));
    let serialized = '';
    do {
      serialized = JSON.stringify({
        version: 1,
        draft,
        controls,
        revision: configuration?.revision ?? saved.revision,
        turns: retained,
      });
      if (serialized.length <= maxPageState) break;
      retained.shift();
    } while (retained.length);
    if (serialized.length <= maxPageState) lifecycle.state.setSerialized(serialized);
  }, [lifecycle?.state.key, draft, turns, controls, configuration?.revision]);
  const { approve, dismiss, dialog } = useApproval(visible);
  const { chooseModel, modelPicker } = usePluginModelPicker(visible);
  const alive = (op: Active) => active.current === op && !op.ctrl.signal.aborted && visibility.current && !document.hidden;
  const rawCall = (method: string, input: unknown, signal = frame.current!.signal) =>
    callPanel(scope, surface, instance, method, input, signal);
  async function provider(input: ChatProviderInput, signal = frame.current!.signal) {
    return readChatReply(await rawCall('chat.provider', { input }, signal));
  }
  const patch = (id: string, data: Partial<PluginChatTurn>) =>
    setTurns((rows) => rows.map((row) => (row.id === id ? { ...row, ...data } : row)));
  function release(id: string) {
    if (!frame.current || frame.current.signal.aborted) return;
    void provider({ op: 'release', requestId: id }, AbortSignal.timeout(5000)).catch(() => {});
  }
  function stop() {
    const op = active.current;
    if (!op) return;
    active.current = null;
    op.ctrl.abort();
    if (op.modelRequest) {
      dismiss(op.modelRequest);
      void PluginService.cancel(op.modelRequest).catch(() => {});
    }
    release(op.id);
    patch(op.id, { phase: 'stopped' });
  }
  function acceptState(next: ChatProviderState | undefined) {
    if (!next) return;
    const previous = configurationRef.current;
    if (previous && previous.revision !== next.revision) {
      stop();
      setTurns([]);
      setReplyTarget(null);
    }
    configurationRef.current = next;
    setConfiguration(next);
    setControls(Object.fromEntries((next.controls ?? []).map((c) => [c.id, c.value])));
  }
  const onEvent = useEffectEvent((event: string, payload: unknown) => {
    if (
      active.current &&
      alive(active.current) &&
      event === 'post:work.chat.delta' &&
      acceptsChatEvent(active.current, instance, payload)
    ) {
      if (payload.sequence <= (active.current!.lastSequence ?? 0)) return;
      active.current!.lastSequence = payload.sequence;
      try {
        const reply = readChatReply(payload.reply);
        if (reply.result) patch(active.current!.id, { result: reply.result });
      } catch (cause) {
        stop();
        setProblem(pluginError(cause));
      }
    }
    if (event === 'post:kb.configured' || event === 'project.linksChanged') {
      stop();
      if (visibility.current) refresh();
    }
  });
  function refresh() {
    requestConfiguration();
  }
  function requestConfiguration(input: ChatProviderInput & { op: 'state' | 'configure' } = { op: 'state' }) {
    modelPickerGeneration.current++;
    configurations.current?.request(input);
  }
  useEffect(() => {
    const controller = new AbortController();
    frame.current = controller;
    setConnected(false);
    configurationReady.current = false;
    setConfiguring(true);
    let off: (() => void) | undefined;
    const queue = new ChatConfiguration({
      controls: Object.keys(saved.controls).length ? saved.controls : undefined,
      load: async (input, signal) => {
        const reply = await provider(input, AbortSignal.any([controller.signal, signal]));
        if (!reply.state) throw new Error('聊天 provider 未返回配置');
        return reply.state;
      },
      accept: (next) => {
        if (controller.signal.aborted || !visibility.current || document.hidden) return;
        acceptState(next);
        configurationReady.current = true;
        setConnected(true);
        setProblem('');
      },
      reject: (cause) => {
        if (!controller.signal.aborted && visibility.current && !document.hidden) setProblem(pluginError(cause));
      },
      pending: (busy) => {
        if (controller.signal.aborted) return;
        if (busy) configurationReady.current = false;
        setConfiguring(busy);
      },
    });
    void (async () => {
      const methods = await PluginService.methods.with({ signal: controller.signal })(
        scope,
        surface,
        extension.item.id,
        instance,
      );
      if (controller.signal.aborted) return;
      if (!methods.includes('chat.provider')) throw new Error('请更新 Work 并信任插件 Worker 以启用完整对话区');
      configurations.current = queue;
      off = subscribePanel(scope, extension.item.id, instance, onEvent);
      if (visibility.current && !document.hidden) queue.resume();
    })().catch((cause) => {
      if (!controller.signal.aborted) {
        setProblem(pluginError(cause));
        setConfiguring(false);
      }
    });
    return () => {
      stop();
      modelPickerGeneration.current++;
      queue.dispose();
      if (configurations.current === queue) configurations.current = null;
      controller.abort();
      off?.();
      void PluginService.detachFrame(instance).catch(() => {});
    };
  }, [scope.project, scope.identity, scope.epoch, scope.key, scope.hash, surface, extension.item.id, instance]);
  useEffect(() => {
    const updateVisibility = () => {
      if (!visibility.current || document.hidden) {
        previewGeneration.current++;
        setPreview(undefined);
        setToolsOpen(false);
        stop();
        modelPickerGeneration.current++;
        configurationReady.current = false;
        configurations.current?.pause();
      } else configurations.current?.resume();
    };
    updateVisibility();
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, [visible]);

  async function run(question: string, previous: PluginChatTurn[], preserveDraft = false) {
    if (
      !connected ||
      !configuration ||
      !configurationReady.current ||
      configurations.current?.busy ||
      active.current ||
      !visible ||
      document.hidden ||
      !question.trim()
    )
      return;
    const op: Active = { id: crypto.randomUUID(), ctrl: new AbortController() };
    active.current = op;
    setProblem('');
    const start: PluginChatTurn = {
      id: op.id,
      question: question.trim(),
      at: Date.now(),
      revision: JSON.stringify([configuration.revision, controls]),
      result: { markdown: '' },
      phase: 'working',
    };
    setTurns([...previous, start].slice(-recentChatLimit));
    if (!preserveDraft) {
      setDraft('');
      setReplyTarget(null);
    }
    const signal = AbortSignal.any([op.ctrl.signal, frame.current!.signal]);
    try {
      // Capture the single-use saved choice on the submit gesture, before retrieval.
      const choice = configuration.model
        ? rawCall('model.begin', configuration.model, signal).catch(() => null)
        : Promise.resolve(null);
      const [selected, first] = await Promise.all([
        choice,
        provider(
          {
            op: 'submit',
            requestId: op.id,
            query: question,
            controls,
            history: chatHistory(previous, JSON.stringify([configuration.revision, controls])),
          },
          signal,
        ),
      ]);
      if (!alive(op)) return;
      if (first.result) patch(op.id, { result: first.result });
      if (first.generation) {
        const model = configuration.model;
        if (!model) throw new Error('provider 未提供模型配置');
        let raw = '';
        let checking = false,
          checked = '';
        const check = async () => {
          if (checking || !alive(op)) return;
          checking = true;
          try {
            while (alive(op) && checked !== raw) {
              checked = raw;
              const reply = await provider({ op: 'update', requestId: op.id, text: checked }, signal);
              if (alive(op) && reply.result) patch(op.id, { result: reply.result });
            }
          } catch {
            /* Final verification below reports invalidated sources. */
          } finally {
            checking = false;
          }
        };
        let text = '';
        try {
          const pending = (await rawCall(
            'model.generate',
            {
              ...model,
              prompt: first.generation.prompt,
              ...(selected && typeof selected === 'object' && 'selection' in selected ? { selection: selected.selection } : {}),
            },
            signal,
          )) as PluginRequest | { linked: true; id: string };
          op.modelRequest = pending.id;
          const cancel = () => dismiss(pending.id);
          signal.addEventListener('abort', cancel, { once: true });
          let request;
          try {
            request =
              'linked' in pending
                ? pending
                : await approve(extension.manifest, scope, pending.operation, pending, () => alive(op));
          } finally {
            signal.removeEventListener('abort', cancel);
          }
          if (!request || !alive(op)) {
            if (request) void PluginService.cancel(request.id);
            stop();
            return;
          }
          const out = new Channel<string>((delta) => {
            if (!alive(op) || typeof delta !== 'string') return;
            raw += delta;
            if (raw.length > 8192) {
              op.ctrl.abort();
              return;
            }
            void check();
          });
          text = await PluginService.generateModel.with({ signal })(request.id, out);
        } catch (cause) {
          if (signal.aborted) throw cause;
          text = '';
        }
        // Prevent a slower partial verification from replacing the final result.
        while (checking && alive(op)) await new Promise((resolve) => setTimeout(resolve, 10));
        if (!alive(op)) return;
        const last = await provider({ op: 'complete', requestId: op.id, text }, signal);
        if (alive(op) && last.result) patch(op.id, { result: last.result });
      }
      if (alive(op)) patch(op.id, { phase: 'done' });
    } catch (cause) {
      if (alive(op)) {
        patch(op.id, { phase: 'failed', problem: pluginError(cause) });
        setProblem(pluginError(cause));
      }
    } finally {
      if (active.current === op) {
        active.current = null;
        if (op.ctrl.signal.aborted) patch(op.id, { phase: 'stopped' });
      }
      release(op.id);
    }
  }
  function configure(next: Record<string, string>) {
    stop();
    setControls(next);
    requestConfiguration({ op: 'state', controls: next });
  }
  async function pickModel(button: HTMLElement) {
    stop();
    const owner = frame.current;
    const generation = ++modelPickerGeneration.current;
    const current = () =>
      frame.current === owner &&
      !owner?.signal.aborted &&
      visibility.current &&
      !document.hidden &&
      generation === modelPickerGeneration.current;
    try {
      const models = (await rawCall('model.list', {})) as { agent: string; model: string }[];
      if (!current()) return;
      const choice = await chooseModel(button, { ...configurationRef.current?.model }, models, owner!.signal);
      if (choice && current()) requestConfiguration({ op: 'configure', model: choice });
    } catch (cause) {
      if (current()) setProblem(pluginError(cause));
    }
  }
  async function action(op: 'document' | 'evidence', input: JSONValue) {
    const request = ++previewGeneration.current;
    const signal = frame.current?.signal;
    if (!signal) return;
    const current = () => request === previewGeneration.current && !signal.aborted && visibility.current && !document.hidden;
    try {
      const reply = await provider({ op, input });
      if (!current()) return;
      if (reply.preview && 'path' in reply.preview) {
        const { path, title } = reply.preview;
        const doc = await PluginService.previewFile.with({ signal })(scope, surface, instance, path);
        if (!current()) return;
        setPreview({
          title,
          file: {
            name: path.split('/').pop()!,
            path,
            project: scope.project,
            doc,
            validate: (checkSignal) =>
              PluginService.validatePreviewFile.with({ signal: checkSignal })(scope, surface, instance, path, doc.version),
          },
        });
      } else if (reply.preview) setPreview(reply.preview);
      if (reply.draft) requestPlugin(panelDraft(getPlugins(), scope, reply.draft));
    } catch (cause) {
      if (current()) setProblem(pluginError(cause));
    }
  }
  const messages: ChatMessage[] = useMemo(
    () =>
      turns.flatMap((t) => [
        { id: t.id + ':user', role: 'user', markdown: t.question, timestamp: t.at },
        {
          id: t.id,
          role: 'assistant',
          markdown: t.result.markdown || (t.phase === 'failed' ? (t.problem ?? '请求失败，请重试') : ''),
          timestamp: t.at,
          streaming: t.phase === 'working',
          streamingPhase: t.result.markdown ? 'streaming' : 'connecting',
          stopped: t.phase === 'stopped',
          failed: t.phase === 'failed',
        },
      ]),
    [turns],
  );
  const { state, actions } = useExternalChat(
    {
      id: instance,
      title: view.title,
      messages,
      draft,
      onDraft: setDraft,
      reply: { target: replyTarget, onChange: setReplyTarget },
      onSend: (question, context) => void run(chatReplyText(question, context?.replyTo), turns),
      onStop: stop,
      visible,
      working: turns.some((t) => t.phase === 'working'),
      disabled: !connected
        ? '正在连接聊天 provider'
        : configuring
          ? '正在更新聊天配置'
          : !configurationReady.current
            ? problem || '聊天配置尚未就绪'
            : '',
    },
    () => {
      stop();
      setTurns([]);
      setReplyTarget(null);
    },
  );
  const toolsItem =
    view.tools &&
    extension.manifest.items.find((item) => item.kind === 'panels' && item.id === view.tools && item.frame === 'iframe');
  const { snapshot } = usePlugins();
  const install = snapshot?.installed.find((i) => i.current.manifest.key === scope.key);
  const canPreviewFile =
    snapshot?.project === scope.project &&
    snapshot.identity === scope.identity &&
    snapshot.epoch === scope.epoch &&
    install?.enabled &&
    hasGrant(install, scope, 'workspace:read');
  useEffect(() => {
    if (preview && 'file' in preview && !canPreviewFile) {
      previewGeneration.current++;
      setPreview(undefined);
    }
  }, [canPreviewFile, preview]);
  const tools =
    toolsItem && install && featureEnabled(install, 'panels', toolsItem.id)
      ? { manifest: extension.manifest, item: toolsItem }
      : null;
  const toolbar = (
    <div className="flex flex-wrap items-center gap-1">
      {(configuration?.controls ?? []).map((control) => (
        <SelectField
          key={control.id}
          label={control.label}
          value={controls[control.id] ?? control.value}
          options={control.options}
          className="h-7 w-auto max-w-36 text-xs"
          change={(value) => void configure({ ...controls, [control.id]: value })}
        />
      ))}
      <Button
        size="toolbar"
        variant="ghost-muted"
        className="max-w-44"
        data-plugin-chat-model-picker=""
        onClick={(event) => void pickModel(event.currentTarget)}
      >
        <span className="truncate">{configuration?.modelLabel ?? '选择模型'}</span>
      </Button>
      {configuration?.model && (
        <Button
          size="toolbar"
          variant="ghost-muted"
          onClick={() => {
            stop();
            requestConfiguration({ op: 'configure', input: { source: 'local' } });
          }}
        >
          本地模型
        </Button>
      )}
    </div>
  );
  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-plugin-renderer="declarative-chat"
      data-plugin-surface={surface}
    >
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <BookOpen className="size-4" />
        <span className="flex-1 text-sm font-medium">{view.title}</span>
        {tools && (
          <Button
            size="icon-toolbar"
            variant="ghost-muted"
            ref={toolsTrigger}
            aria-label={view.title + '资料与设置'}
            title="资料与设置"
            data-plugin-chat-settings=""
            onClick={() => setToolsOpen(true)}
          >
            <Settings2 />
          </Button>
        )}
        <Button size="icon-toolbar" variant="ghost-muted" aria-label="清空对话" onClick={actions.clearConversation}>
          <Trash2 />
        </Button>
      </header>
      {problem && (
        <div role="alert" className="text-destructive flex items-center gap-2 px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 wrap-anywhere">{problem}</span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              if (!connected) setInstance(crypto.randomUUID());
              else refresh();
            }}
          >
            <RotateCcw />
            重试
          </Button>
        </div>
      )}
      <ChatExtensionContext.Provider
        value={{
          body: (message) => {
            const procedure = turns.find((t) => t.id === message.id)?.result.procedure;
            return procedure ? (
              <ChatProcedure
                key={message.id}
                procedure={procedure}
                citations={turns.find((t) => t.id === message.id)?.result.citations}
                action={(op, input) => void action(op, input)}
              />
            ) : undefined;
          },
          title: view.title,
          placeholder: '输入问题，Enter 发送，Shift+Enter 换行',
          toolbar,
          reply: true,
          stop,
          canRetry: (id) => !configuring && configurationReady.current && turns.at(-1)?.id === id,
          retry: (id) => {
            const index = turns.findIndex((t) => t.id === id);
            if (index >= 0 && index === turns.length - 1) void run(turns[index]!.question, turns.slice(0, index), true);
          },
          message: (message) => {
            const result = turns.find((t) => t.id === message.id)?.result;
            if (!result) return null;
            return (
              <ChatMessageExtras
                key={message.id}
                result={result}
                busy={!!message.streaming}
                action={(op, input) => void action(op, input)}
              />
            );
          },
        }}
      >
        <ExternalChat state={state} actions={actions}>
          <ChatPane />
        </ExternalChat>
      </ChatExtensionContext.Provider>
      {dialog}
      {modelPicker}
      <Dialog
        open={!!preview && ('content' in preview || !!canPreviewFile)}
        onOpenChange={(open) => {
          if (!open) setPreview(undefined);
        }}
      >
        <DialogContent className={preview && 'file' in preview ? 'h-[80dvh] max-w-5xl overflow-hidden' : 'max-w-3xl'}>
          <DialogHeader>
            <DialogTitle>{preview?.title ?? '原文预览'}</DialogTitle>
            <DialogDescription>来自插件核验的原文。</DialogDescription>
          </DialogHeader>
          {preview && 'file' in preview ? (
            <Suspense fallback={null}>
              <SharedFilePreview file={preview.file} />
            </Suspense>
          ) : (
            <pre className="scrollbar-sleek overflow-auto text-sm whitespace-pre-wrap">{preview?.content}</pre>
          )}
        </DialogContent>
      </Dialog>
      <Sheet
        open={visible && toolsOpen && !!tools}
        onOpenChange={(open) => {
          setToolsOpen(open);
          if (!open && visible) refresh();
        }}
      >
        <SheetContent
          side="right"
          className="gap-0 overflow-hidden p-0 data-[side=right]:w-full data-[side=right]:max-w-full data-[side=right]:sm:w-[560px] data-[side=right]:sm:max-w-[560px]"
          data-plugin-chat-settings-panel=""
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (visible && toolsTrigger.current?.isConnected) toolsTrigger.current.focus({ preventScroll: true });
          }}
        >
          <SheetHeader className="min-h-14 shrink-0 justify-center gap-1 border-b px-5 py-3.5 pr-14">
            <SheetTitle className="text-sm leading-6 font-semibold">资料与设置</SheetTitle>
            <SheetDescription className="text-xs leading-5">管理知识库资料、关联项目和检索模型。</SheetDescription>
          </SheetHeader>
          {tools && toolsOpen && visible && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <Suspense fallback={<PanelLoading label="知识库管理" />}>
                <Frame scope={scope} extension={tools} page={false} />
              </Suspense>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </section>
  );
}
