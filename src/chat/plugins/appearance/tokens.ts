// Monaco uses its own token names for both editor themes and semantic tokens.
const rules: [string, string][] = [
  ['comment', 'comment'],
  ['string.regexp', 'regexp'],
  ['string', 'string'],
  ['constant.numeric', 'number'],
  ['constant.language', 'keyword'],
  ['constant.character.escape', 'string'],
  ['constant', 'constant'],
  ['keyword.control', 'keyword.flow'],
  ['keyword.operator', 'operator'],
  ['keyword', 'keyword'],
  ['storage', 'keyword'],
  ['support.constant', 'constant'],
  ['variable.language', 'keyword'],
  ['variable.parameter', 'variable.parameter'],
  ['support.variable', 'variable.predefined'],
  ['variable', 'identifier'],
  ['entity.name.function', 'function'],
  ['support.function', 'function'],
  ['entity.name.tag', 'tag'],
  ['entity.other.attribute-name', 'attribute.name'],
  ['entity.name', 'type'],
  ['support.type', 'type'],
  ['support.class', 'type'],
  ['entity.other.inherited-class', 'type'],
  ['punctuation', 'delimiter'],
  ['invalid', 'invalid'],
  ['markup.heading', 'keyword.heading'],
  ['markup.bold', 'strong'],
  ['markup.italic', 'emphasis'],
  ['markup.raw', 'string.raw'],
  ['markup.underline.link', 'string.link'],
];
export const tokenTypes = Array.from(new Set(rules.map(([, type]) => type)));
export function tokenName(scope: string) {
  return rules.find(([prefix]) => scope === prefix || scope.startsWith(prefix + '.'))?.[1];
}
export function tokenIndex(scopes: string[]) {
  for (let i = scopes.length - 1; i > 0; i--) {
    const type = tokenName(scopes[i]!);
    if (type) return tokenTypes.indexOf(type);
  }
  return -1;
}
export function matchSyntax(path: string, syntax: { extensions: string[]; filenames: string[] }) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (syntax.filenames.some((file) => file.toLowerCase() === name)) return Number.MAX_SAFE_INTEGER;
  return syntax.extensions.reduce((best, ext) => (name.endsWith(ext.toLowerCase()) ? Math.max(ext.length, best) : best), 0);
}
