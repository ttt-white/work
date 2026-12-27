// Keep one PTY write in flight. Consecutive keystrokes arriving during the
// round trip share the next write. Never replay a failed or interrupted batch.
type Pending = { text: string; settle: (sent: boolean) => void };
const encoder = new TextEncoder();
export function terminalInput(write: (text: string) => Promise<void>, report: (error: unknown) => void) {
  let waiting: Pending[] = [];
  let bytes = 0;
  let sending = false;
  let generation = 0;
  function clear() {
    generation++;
    for (const item of waiting) item.settle(false);
    waiting = [];
    bytes = 0;
  }
  async function drain() {
    if (sending) return;
    sending = true;
    try {
      while (waiting.length) {
        const current = generation;
        const batch = waiting;
        waiting = [];
        bytes = 0;
        try {
          await write(batch.map((item) => item.text).join(''));
          for (const item of batch) item.settle(current === generation);
        } catch (error) {
          for (const item of batch) item.settle(false);
          if (current === generation) {
            clear();
            report(error);
          }
        }
      }
    } finally {
      sending = false;
    }
  }
  function send(text: string) {
    if (!text) return Promise.resolve(false);
    bytes += encoder.encode(text).byteLength;
    if (waiting.length >= 256 || bytes > 64 * 1024) {
      clear();
      report(new Error('输入量过大，已丢弃等待发送的内容。请核对终端后再操作。'));
      return Promise.resolve(false);
    }
    return new Promise<boolean>((settle) => {
      waiting.push({ text, settle });
      void drain();
    });
  }
  return { send, clear };
}
