import type { Plugin } from 'vite';

// Use the locked package as the source of truth for names, aliases and embedded
// languages. Only a small lookup table and literal import() calls reach Vite.
export function highlightRegistry(): Plugin {
  const id = 'virtual:work-highlight-languages';
  return {
    name: 'work-highlight-languages',
    resolveId(source) { return source === id ? '\0' + id : null; },
    async load(source) {
      if (source !== '\0' + id) return null;
      const { default: hljs } = await import('highlight.js');
      const names = hljs.listLanguages();
      const aliases: Record<string,string> = {};
      const nested: Record<string,string[]> = {};
      for (const name of names) {
        const grammar = hljs.getLanguage(name)!;
        for (const alias of grammar.aliases ?? []) {
          if (hljs.getLanguage(alias) === grammar) aliases[alias.toLowerCase()] = name;
        }
        const seen = new Set<object>();
        const deps = new Set<string>();
        function visit(value: unknown) {
          if (!value || typeof value !== 'object' || seen.has(value)) return;
          seen.add(value);
          for (const [key, child] of Object.entries(value)) {
            if (key !== 'subLanguage') visit(child);
            else if (typeof child === 'string') deps.add(child);
            else if (Array.isArray(child)) for (const language of child.length ? child : names) deps.add(language);
          }
        }
        visit(grammar);
        deps.delete(name);
        if (deps.size) nested[name] = [...deps];
      }
      const loads = names.map(name => JSON.stringify(name) + ':()=>import(' + JSON.stringify('highlight.js/lib/languages/'+name) + ')');
      return 'export const aliases='+JSON.stringify(aliases)+', nested='+JSON.stringify(nested)+', loaders={'+loads.join(',')+'};';
    },
  };
}
