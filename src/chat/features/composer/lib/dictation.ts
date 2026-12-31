import type { DictationEvent } from '@/mygo';

export type VoicePreferences = { enabled: boolean; mode: 'auto' | 'hold' | 'toggle'; language: string };
export const voiceLanguages = ['auto', 'zh-CN', 'zh-TW', 'zh-HK', 'en-US', 'en-GB', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES'];

export function voicePreferences(value: unknown): VoicePreferences {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const { enabled, mode, language } = record;
  return {
    enabled: enabled === true,
    mode: mode === 'hold' || mode === 'toggle' ? mode : 'auto',
    language: typeof language === 'string' && voiceLanguages.includes(language) ? language : 'auto',
  };
}

// Orca's dictation-transcript-spacing: space Western words, but not CJK or paired punctuation.
function separator(left: string, right: string) {
  if (!left || !right || /\s$/.test(left) || /^\s/.test(right)) return '';
  const edge = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303fー・\uff00-\uff9f\uffe0-\uffef]/u;
  const last = Array.from(left.slice(-2)).at(-1) ?? '';
  const first = Array.from(right.slice(0, 2))[0] ?? '';
  return edge.test(last) || edge.test(first) || /[([{《「『“‘«„]/.test(last) || /[,.;:!?%)\]}”’»]/.test(first) ? '' : ' ';
}

export function spacedTranscript(before: string, text: string, after: string) {
  const opens = /(^|[\s([{])["'`]$/.test(before.slice(-2));
  const closes = /^["'`]([^\p{L}\p{N}]|$)/u.test(after) && /["'`]/.test(before);
  return (opens ? '' : separator(before, text)) + text + (closes ? '' : separator(text, after));
}

export function dictationError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('permission_denied')) return '听写需要麦克风和语音识别权限，请在系统设置的“隐私与安全性”中允许访问。';
  if (message.includes('already_active')) return '已有听写正在进行，请先结束该听写。';
  if (message.includes('unsupported_language')) return '本机语音识别不支持所选语言。';
  if (message.includes('on_device_unavailable')) return '本机语音识别不可用，请检查语言包和麦克风。';
  return `听写失败：${message || '请重试'}`;
}

export type DictationView = { phase: 'starting' | 'listening' | 'stopping'; preview: string; queued: boolean };
export type DictationIntent = 'send' | 'steer';
type DictationAPI = {
  start: (language: string, signal: AbortSignal) => Promise<string>;
  next: (id: string, signal: AbortSignal) => Promise<DictationEvent>;
  finish: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
};

/** One owner, one outstanding poll. Only a successful terminal event commits text or a queued send. */
export function startDictationRun(
  api: DictationAPI,
  language: string,
  handlers: {
    change: (view: DictationView | null) => void;
    deliver: (text: string, intent: DictationIntent | null) => void;
    error: (message: string) => void;
  },
) {
  const controller = new AbortController();
  const { signal } = controller;
  let id = '';
  let intent: DictationIntent | null = null;
  let view: DictationView = { phase: 'starting', preview: '', queued: false };
  const update = (changes: Partial<DictationView>) => {
    view = { ...view, ...changes };
    handlers.change(view);
  };
  const cancel = () => {
    if (signal.aborted) return;
    controller.abort();
    if (id) void api.cancel(id).catch(() => {});
    handlers.change(null);
  };
  const fail = (error: unknown) => {
    if (signal.aborted) return;
    cancel();
    handlers.error(dictationError(error));
  };
  const finish = (send: DictationIntent | null = null) => {
    if (signal.aborted) return;
    // Releasing a hold while the OS is still asking for permission must not start recording later.
    if (!id) return cancel();
    if (send && !intent) {
      intent = send;
      update({ queued: true });
    }
    if (view.phase === 'stopping') return;
    update({ phase: 'stopping' });
    void api.finish(id).catch(fail);
  };
  async function read() {
    id = await api.start(language, signal);
    if (signal.aborted) {
      await api.cancel(id);
      return;
    }
    let final = '';
    while (!signal.aborted) {
      const event = await api.next(id, signal);
      if (signal.aborted) return;
      switch (event.kind) {
        case 'ready':
          if (view.phase === 'starting') update({ phase: 'listening' });
          break;
        case 'partial':
          if (!final) update({ preview: event.text });
          break;
        case 'final':
          final = event.text.trim();
          update({ phase: 'stopping', preview: final });
          break;
        case 'error':
          fail(event.message);
          return;
        case 'stopped':
          controller.abort();
          handlers.change(null);
          if (final) handlers.deliver(final, intent);
          else handlers.error('未识别到语音，已保留草稿。');
          return;
        default:
          throw new Error('本机语音识别返回未知状态');
      }
    }
  }
  handlers.change(view);
  const settled = read().catch(fail);
  return { cancel, finish, settled };
}
