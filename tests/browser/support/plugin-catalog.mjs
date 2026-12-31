// Local Work host responses for browsing, preview and resource tests.
// The catalog contains summaries. Only the installed copies include executable entries.
export function sampleCatalog() {
  const url = 'https://example.org/demo/plugins.git';
  const packages = [],
    assets = {},
    counts = {};
  function add(id, name, kinds, fileTypes = []) {
    const key = 'demo.' + id;
    const listing = { name: '开发测试目录', categories: [], fileTypes, contributes: [], themePreview: [] };
    const manifest = {
      key,
      name,
      kinds,
      listing,
      version: '1.0.0',
      pluginApi: 0,
      engine: '>=0.1.0',
      execution: 'data',
      hash: id + '-v1',
      description: name + ' 测试插件',
      tasks: [],
      capabilities: [],
      items: [],
      problems: [],
      images: [],
    };
    counts[key] = 1000 - packages.length;
    packages.push({ manifest, source: { kind: 'catalog', catalog: url, url, commit: 'a'.repeat(40), ref: 'main', path: id } });
    return manifest;
  }
  function asset(m, item, value) {
    m.items.push({ extensions: [], filenames: [], ...item });
    assets[[m.key, item.kind, item.id].join('/')] = JSON.stringify(value);
  }
  for (const id of ['midnight-theme', 'dark-theme', 'light-theme', 'ocean-theme']) {
    const m = add(id, id, ['themes', 'terminalThemes']);
    m.hasCover = true;
    m.images = ['cover', 'first', 'second'].map((name) => ({ path: id + '/' + name + '.png', alt: name }));
    m.listing.themePreview = [{ background: '#0d1117', foreground: '#ffffff', accent: '#4169e1', surface: '#121820' }];
    const dark = id !== 'light-theme';
    const mode = dark ? 'dark' : 'light';
    const title = dark ? 'Dark Default' : 'Light Modern';
    asset(
      m,
      { id: mode, title, themeMode: mode, kind: 'themes' },
      { base: mode, tokens: { '--background': dark ? '#0d1117' : '#ffffff' } },
    );
    asset(
      m,
      { id: mode, title, themeMode: mode, kind: 'terminalThemes' },
      { mode, terminal: { background: dark ? '#0d1117' : '#ffffff' } },
    );
    if (id === 'dark-theme') {
      m.name = '深色主题';
      asset(
        m,
        { id: 'dimmed', title: 'Dark Dimmed', themeMode: 'dark', kind: 'terminalThemes' },
        { mode, terminal: { background: '#232930' } },
      );
    }
  }
  const svg = (color) =>
    'data:image/svg+xml;base64,' +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="' + color + '"/></svg>',
    ).toString('base64');
  asset(
    add('minimal-icons', 'Minimal Icons', ['iconThemes']),
    { kind: 'iconThemes', id: 'minimal', title: 'Minimal' },
    {
      files: { 'icons/typescript.svg': svg('#4499ff'), 'icons/file.svg': svg('currentColor') },
      icons: { file: 'icons/file.svg', folder: 'icons/file.svg' },
      fileExtensions: { ts: 'icons/typescript.svg', tsx: 'icons/typescript.svg' },
    },
  );
  add('spreadsheet', '表格', ['customEditors'], ['xlsx']);
  for (let i = 0; i < 20; i++) {
    const id = 'lang-' + i,
      scopeName = 'source.' + id;
    const m = add(id, '测试语言 ' + i, ['syntaxes']);
    asset(
      m,
      { kind: 'syntaxes', id, title: m.name, extensions: ['.' + id], scopeName },
      {
        grammar: { scopeName, patterns: [{ name: 'constant.numeric.' + id, match: '[0-9]+' }] },
        configuration: {},
      },
    );
  }
  for (let i = 0; i < 16; i++) add('tool-' + i, '工具 ' + i, ['commands']).execution = 'declarative';
  add('future', '开发版', ['panels']).problems = ['需要更新的 Work 接口 >=99.0.0'];
  const catalog = packages.map(({ manifest, source }) => ({ manifest: { ...manifest, items: [] }, source }));
  return { packages, assets, counts, catalog, url };
}
