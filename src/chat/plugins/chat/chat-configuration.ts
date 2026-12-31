import type { ChatProviderInput, ChatProviderState } from '../../../../packages/plugin-sdk/src/sdk';

type ConfigurationInput = ChatProviderInput & { op: 'state' | 'configure' };
type Job = { generation: number; input: ConfigurationInput; controller: AbortController };
type Options = {
  controls?: Record<string, string> | undefined;
  load(input: ConfigurationInput, signal: AbortSignal): Promise<ChatProviderState>;
  accept(state: ChatProviderState): void;
  reject(error: unknown): void;
  pending(busy: boolean): void;
};

/** Serialize provider writes and only commit the latest intent in a live frame. */
export class ChatConfiguration {
  private generation = 0;
  private paused = true;
  private closed = false;
  private queued: Job | null = null;
  private running: Job | null = null;
  private controls: Record<string, string> | undefined;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.controls = options.controls;
  }

  get busy() {
    return !!(this.running || this.queued);
  }

  request(input: ConfigurationInput = { op: 'state' }) {
    if (this.closed || this.paused) return;
    if (input.controls) this.controls = { ...input.controls };
    // Refreshes and scope changes must not erase an unsent model mutation.
    const mutation = input.op === 'configure' ? input : this.queued?.input.op === 'configure' ? this.queued.input : undefined;
    this.queued = {
      generation: ++this.generation,
      input: {
        ...(mutation ?? { op: 'state' }),
        ...(this.controls !== undefined && { controls: this.controls }),
      },
      controller: new AbortController(),
    };
    this.options.pending(true);
    if (!this.running) void this.drain();
  }

  pause() {
    this.paused = true;
    this.generation++;
    this.queued = null;
    this.controls = undefined;
    // Let an accepted mutation settle before a resumed refresh can run.
    if (this.running?.input.op === 'state') this.running.controller.abort();
  }

  resume() {
    if (this.closed || !this.paused) return;
    this.paused = false;
    this.request();
  }

  dispose() {
    this.pause();
    this.closed = true;
    this.running?.controller.abort();
  }

  private async drain() {
    while (!this.closed && !this.paused && this.queued) {
      const job = this.queued;
      this.queued = null;
      this.running = job;
      const current = () => !this.closed && !this.paused && !job.controller.signal.aborted && job.generation === this.generation;
      try {
        const state = await this.options.load(job.input, job.controller.signal);
        if (current()) {
          this.controls = Object.fromEntries((state.controls ?? []).map((control) => [control.id, control.value]));
          this.options.accept(state);
        }
      } catch (error) {
        if (current()) this.options.reject(error);
      } finally {
        this.running = null;
      }
    }
    if (!this.closed) this.options.pending(this.busy);
  }
}
