// Native components rendered inside a trusted plugin's shadow root need the
// host's compiled styles as well as the plugin's own stylesheet. Keep plugin
// rules last and share the cached local assets; no source or npm lookup occurs.
const mounted = new WeakMap<ShadowRoot, { users: number; dispose(): void }>();
export function mountSharedStyles(node: HTMLElement) {
  const root = node.getRootNode();
  if (!(root instanceof ShadowRoot)) return () => {};
  let entry = mounted.get(root);
  if (!entry) {
    const copies = new Map<Element, HTMLElement>();
    const sync = () => {
      const sources = [...document.head.querySelectorAll('link[rel="stylesheet"],style')];
      for (const [source, copy] of copies) {
        if (!sources.includes(source)) {
          copy.remove();
          copies.delete(source);
        }
      }
      let anchor: Node | null = [...root.childNodes].find((n) => ![...copies.values()].includes(n as HTMLElement)) ?? null;
      for (const source of sources.reverse()) {
        let copy = copies.get(source);
        if (!copy) {
          copy = source.cloneNode(true) as HTMLElement;
          copy.dataset['workSharedStyle'] = '';
          copies.set(source, copy);
        }
        if (source instanceof HTMLStyleElement && copy.textContent !== source.textContent) copy.textContent = source.textContent;
        if (source instanceof HTMLLinkElement && (copy as HTMLLinkElement).href !== source.href)
          (copy as HTMLLinkElement).href = source.href;
        if (copy.nextSibling !== anchor) root.insertBefore(copy, anchor);
        anchor = copy;
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['href', 'media', 'disabled'],
    });
    entry = {
      users: 0,
      dispose() {
        observer.disconnect();
        for (const copy of copies.values()) copy.remove();
        mounted.delete(root);
      },
    };
    mounted.set(root, entry);
  }
  entry.users++;
  return () => {
    if (--entry.users === 0) entry.dispose();
  };
}
