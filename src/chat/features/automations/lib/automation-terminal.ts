import { Channel } from 'mygo-runtime';
import { AppService, type AutomationTerminalJob } from '@/mygo';
import { Terminal } from '../../terminal/lib/xterm';
import { AGENT_ORDER } from '@/chat/data';
import { terminalTranscript, workerTerminalReply } from '../../terminal/lib/terminal-transcript';
import { setTerminalPrompt } from '../../orchestration/lib/worker-terminal-prompt';
import { composerMatches, composerScreen, hasAgentComposer, startTerminalHandoff, startupChoice } from '../../terminal/lib/terminal-handoff';

// A background PTY uses the same parser and bracketed-paste handshake as an
// interactive pane. Never send arbitrary shell input or auto-answer a dialog.
const inputRequired =
  /do you trust|trust (?:this|the) (?:folder|project|directory|workspace)|sign in to continue|allow (?:this|once)|would you like to (?:proceed|allow)|需要授权|是否允许|信任此(?:工作区|文件夹|目录)/i;
const terminalChoice =
  /do you want to (?:proceed|allow|trust|make|run)|would you like to run|approve (?:this|once)|allow (?:execution|for this session)|yes, (?:proceed|allow)|enter to confirm|允许一次|是否信任|是否批准|按回车确认/i;
const working =
  /esc(?:ape)? to (?:cancel|interrupt|stop)|ctrl\+c to (?:cancel|interrupt|stop)|press esc|按 esc (?:取消|停止|中断)/i;
export function watch(job: AutomationTerminalJob, release: () => void) {
  const term = new Terminal({ cols: 120, rows: 34, scrollback: 1500, allowProposedApi: false });
  const controller = new AbortController();
  const { signal } = controller;
  const worker = job.runId.startsWith('dispatch_');
  let closed = false,
    submitted = false,
    busy = false,
    previousTranscript = '',
    submittedScreen = '';
  let settle: number | undefined;
  let received = 0,
    rendered = 0,
    waiting = false,
    pasted = false;
  let observe: number | undefined;
  const advance = (action: string, text = '') => AppService.advanceAutomationTerminal(job.runId, job.deliveryId, action, text);
  const screen = () => composerScreen(term);
  const transcript = () => terminalTranscript(term.buffer.active);
  const markSubmitted = (rows: string[]) => {
    submittedScreen = rows.join('\n');
    if (worker) previousTranscript = transcript();
    submitted = true;
  };
  const agent = AGENT_ORDER.find((id) => id === job.agent);
  const finish = (state: string, reply?: string) => {
    if (closed) return;
    closed = true;
    window.clearTimeout(observe);
    setTerminalPrompt(job.runId);
    window.clearTimeout(settle);
    delivery?.cancel();
    const output = state === 'occupied' || (job.reused && !submitted) ? '' : (reply ?? transcript());
    controller.abort();
    term.dispose();
    release();
    void advance(state, output).catch(() => {});
  };
  const deliver = async (action: 'paste' | 'submit') => {
    if (closed || waiting || received !== rendered || !agent) throw new Error('终端画面已变化');
    const frame = screen();
    const text = frame.rows.join('\n');
    if (
      inputRequired.test(text) ||
      terminalChoice.test(text) ||
      working.test(text) ||
      startupChoice(agent, text) ||
      (action === 'submit' && agent === 'claude' && !hasAgentComposer(agent, frame)) ||
      (job.reused && !composerMatches(agent, frame, action === 'paste' ? '' : job.prompt))
    )
      throw new Error('终端正在等待输入');
    if (action === 'submit') markSubmitted(frame.rows);
    else pasted = true;
    await AppService.writeAutomationTerminal(job.runId, job.deliveryId, action, rendered);
  };
  const startDelivery = () =>
    agent
      ? startTerminalHandoff({
          agent,
          prompt: job.prompt,
          guarded: !!job.reused,
          screen,
          write: (data) => deliver(data === '\r' ? 'submit' : 'paste'),
          complete: (state) => {
            if (state === 'manual') finish(job.reused ? 'occupied' : 'manual');
            if (state === 'draft') {
              void deliver('submit').catch(() => finish(job.reused ? 'occupied' : 'manual'));
            }
          },
        })
      : null;
  let delivery = startDelivery();
  const cancel = () => finish('disconnected');
  if (!agent || !delivery) {
    finish('manual');
    return cancel;
  }
  const parsed = () => {
    if (closed || rendered !== received) return;
    window.clearTimeout(settle);
    const frame = screen(),
      text = frame.rows.join('\n');
    // Very fast local turns can go straight from the paste echo to the next
    // prompt without an observable busy frame. Never infer success from silence.
    const reply =
      worker && text.includes('}') ? workerTerminalReply(transcript(), job.runId, previousTranscript, job.prompt) : undefined;
    // Hold only a new prompt. Scrolling assistant text and previous prompts
    // cannot trigger a key. Each control is bound to one rendered frame.
    const dialog =
      !reply &&
      text !== submittedScreen &&
      (inputRequired.test(text) || terminalChoice.test(text) || (!submitted && startupChoice(agent, text)));
    if (job.interactive && (dialog || waiting)) {
      if (!submitted) delivery?.cancel();
      waiting = true;
      const offset = rendered;
      observe = window.setTimeout(() => {
        if (closed || received !== offset) return;
        void AppService.observeOrchestrationTerminal(job.runId, job.deliveryId, offset, dialog)
          .then((id) => {
            if (closed || received !== offset) return;
            if (dialog) {
              if (id)
                setTerminalPrompt(job.runId, {
                  id,
                  screen: frame.rows
                    .map((line) => line.trimEnd())
                    .join('\n')
                    .trimEnd(),
                  submitted,
                });
              return;
            }
            waiting = false;
            if (!submitted) {
              if (pasted) return finish('manual');
              delivery = startDelivery();
            } else busy = true;
            parsed();
          })
          .catch(() => {
            if (!closed && received === offset) finish('disconnected');
          });
      }, 130);
      return;
    }
    if (!submitted) {
      delivery?.rendered();
      return;
    }
    if (working.test(text)) {
      busy = true;
      return;
    }
    if (!reply && inputRequired.test(text)) {
      finish('waiting');
      return;
    }
    if (text === submittedScreen || !hasAgentComposer(agent, frame)) return;
    // Wait for a working -> ready transition, or a provider's explicit turn
    // footer. An echoed prompt alone never counts as a completed run.
    if (
      !reply &&
      !busy &&
      !/worked for |tokens? (?:used|remaining)|(?:^|\n)\s*✓\s*(?:done|完成)|(?:^|\n)\s*(?:turn complete|任务完成)\b/im.test(text)
    )
      return;
    // An idle TUI without a fresh receipt may still show a previous question.
    // Archive the screen, but don't parse that scrollback as a new reply.
    settle = window.setTimeout(() => finish(worker && !reply ? 'idle' : 'completed', reply), 1100);
  };
  void AppService.watchAutomationTerminal
    .with({ signal })(
      job.runId,
      job.deliveryId,
      new Channel<string>((chunk) => {
        if (closed || !chunk) return;
        const data = Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0));
        received += data.length;
        window.clearTimeout(observe);
        window.clearTimeout(settle);
        if (waiting) setTerminalPrompt(job.runId);
        term.write(data, () => {
          rendered += data.length;
          parsed();
        });
      }),
    )
    .then(cancel, cancel);
  return cancel;
}
