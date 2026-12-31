export function createPluginHost<T extends (...args: never[]) => unknown>(
  has: (method: string) => boolean,
  call: T,
): {
  has: (method: string) => boolean;
  call: T;
  describe: (method: string) => { method: string; available: boolean; reason: 'UNAVAILABLE' | null };
  request: (
    input: { id: string; method: string; params?: unknown },
    options?: { signal?: AbortSignal },
  ) => Promise<{ id: string; ok: true; result: unknown } | { id: string; ok: false; error: { code: string; message: string } }>;
};
