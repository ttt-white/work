// An Xterm write is asynchronous. Keep the carry between writes in its UTF-8
// decoder, and split on Base64 quanta instead of creating one large JS string.
export function replayTerminal(encoded: string, write: (chunk: Uint8Array) => void) {
  const direct = (Uint8Array as typeof Uint8Array & { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  const step = 32 * 1024;
  for (let start = 0; start < encoded.length; start += step) {
    const part = encoded.slice(start, start + step);
    if (direct) write(direct(part));
    else {
      const bytes = atob(part);
      const chunk = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) chunk[i] = bytes.charCodeAt(i);
      write(chunk);
    }
  }
}
