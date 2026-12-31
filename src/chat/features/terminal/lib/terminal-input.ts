// MyGo may dispatch calls concurrently. Keep input ordered per PTY, even if
// its pane is remounted between a paste and the next keypress.
export function createTerminalWriter(write: (ptyId: string, data: string) => Promise<void>) {
  const pending = new Map<string, Promise<void>>();
  return (ptyId: string, data: string) => {
    // A failed paste must also discard an Enter already waiting behind it.
    const next = (pending.get(ptyId) ?? Promise.resolve()).then(() => write(ptyId, data));
    pending.set(ptyId, next);
    const release = () => {
      if (pending.get(ptyId) === next) pending.delete(ptyId);
    };
    void next.then(release, release);
    return next;
  };
}
