declare module 'virtual:work-highlight-languages' {
  export const aliases: Record<string, string>;
  export const nested: Record<string, string[]>;
  export const loaders: Record<string, () => Promise<{default: import('highlight.js').LanguageFn}>>;
}
