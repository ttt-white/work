import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pluginDirectory } from './plugin-directory.mjs';

const { values } = parseArgs({
  options: {
    write: { type: 'boolean', default: false },
    plugins: { type: 'boolean', default: false },
    'plugin-repo': { type: 'string' },
  },
});
const root = fileURLToPath(new URL('../../', import.meta.url));
const source = resolve(root, 'packages/work-ui');
const header = '// Generated from packages/work-ui. Edit the source, then run pnpm ui:sync.\n';
const cssHeader = '/* Generated from packages/work-ui/styles.css. */\n';
const entries = (await readdir(resolve(source, 'src'))).filter((name) => /\.tsx?$/.test(name)).sort();
const sources = new Map(
  await Promise.all(entries.map(async (name) => [name, await readFile(resolve(source, 'src', name), 'utf8')])),
);
const button = await readFile(resolve(source, 'adapters/hinted-button.tsx'), 'utf8');
const tooltip = await readFile(resolve(source, 'adapters/hinted-tooltip.tsx'), 'utf8');
const styles = await readFile(resolve(source, 'styles.css'), 'utf8');
const interactions = await readFile(resolve(source, 'interactions.css'), 'utf8');
const verifier = await readFile(resolve(source, 'verify.mjs'), 'utf8');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const revision = sha(
  JSON.stringify([
    ...sources,
    ['button-adapter', button],
    ['tooltip-adapter', tooltip],
    ['styles', styles],
    ['interactions', interactions],
    ['verifier', verifier],
  ]),
);
const changed = [];
async function output(path, text) {
  let actual;
  try {
    actual = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (actual === text) return;
  changed.push(path);
  if (values.write) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
}
function hintedTooltip(host) {
  const prefix = host ? '../shared/lib/' : '@/work/lib/';
  return tooltip
    .replaceAll('@work-keyboard-bindings', prefix + 'keyboard-bindings')
    .replaceAll('@work-use-keyboard-bindings', prefix + 'use-keyboard-bindings');
}

// The workbench keeps its import paths. Runtime code has a single shared source.
for (const name of entries) {
  const module = name.replace(/\.tsx?$/, '');
  const contents =
    name === 'button.tsx'
      ? button
      : name === 'tooltip.tsx'
        ? hintedTooltip(true)
        : "export * from '../../../packages/work-ui/src/" + module + "';\n";
  await output(resolve(root, 'src/chat/ui', name), header + contents);
}
await output(resolve(root, 'src/lib/class-names.ts'), header + "export { cn } from '../../packages/work-ui/src/class-names';\n");

const targets = [{ directory: resolve(root, 'packages/plugin-sdk'), hinted: false }];
if (values.plugins || values['plugin-repo']) {
  const plugins = resolve(values['plugin-repo'] ?? process.env.WORK_PLUGIN_REPO ?? resolve(root, '../../插件'));
  for (const name of [
    '插件开发包',
    '研发协作',
    '工作日历',
    '构建中心',
    '钉钉助手',
    '知识库',
    '消息',
    '接口测试',
    '网页自动化测试',
    '智能测试助手',
    '本机应用测试',
  ]) {
    const directory = pluginDirectory(plugins, name);
    await access(resolve(directory, 'src/work-plugin.json'));
    targets.push({ directory, hinted: name === '消息' });
  }
}
for (const { directory, hinted } of targets) {
  const files = {};
  for (const [name, contents] of sources) {
    const text =
      header + (name === 'button.tsx' && hinted ? button : name === 'tooltip.tsx' && hinted ? hintedTooltip(false) : contents);
    const path = 'ui/components/ui/' + name;
    files[path] = sha(text);
    await output(resolve(directory, path), text);
  }
  const css = cssHeader + styles.replace("'./interactions.css'", "'./work-ui-interactions.css'");
  files['ui/work-ui.css'] = sha(css);
  await output(resolve(directory, 'ui/work-ui.css'), css);
  const interactionCSS = cssHeader + interactions;
  files['ui/work-ui-interactions.css'] = sha(interactionCSS);
  await output(resolve(directory, 'ui/work-ui-interactions.css'), interactionCSS);
  const cn = header + "export { cn } from '../components/ui/class-names';\n";
  files['ui/lib/class-names.ts'] = sha(cn);
  await output(resolve(directory, 'ui/lib/class-names.ts'), cn);
  await output(resolve(directory, 'check-work-ui.mjs'), header + verifier);
  const checkerPath = resolve(directory, 'check-ui.mjs');
  let checker = await readFile(checkerPath, 'utf8');
  if (!checker.includes("from './check-work-ui.mjs'")) {
    checker = "import { checkWorkUI } from './check-work-ui.mjs';\n" + checker;
    checker = checker.replace('export async function checkUI() {', 'export async function checkUI() {\n  checkWorkUI(root);');
    checker = checker.replace("'check-ui.mjs',", "'check-ui.mjs',\n    'check-work-ui.mjs',\n    'work-ui.json',");
    checker = checker.replace('if (compiled.has(path) ||', "if (path === 'ui/work-ui.css' || compiled.has(path) ||");
  }
  await output(checkerPath, checker);
  const builderPath = resolve(directory, 'build.mjs');
  let builder = await readFile(builderPath, 'utf8');
  if (!builder.includes('check-work-ui.mjs'))
    builder = builder.replace(
      /(['"])check-ui\.mjs\1,/,
      (match, quote) => match + '\n    ' + quote + 'check-work-ui.mjs' + quote + ',\n    ' + quote + 'work-ui.json' + quote + ',',
    );
  await output(builderPath, builder);
  const path = resolve(directory, 'ui/theme.css');
  let theme = await readFile(path, 'utf8');
  if (!theme.includes("@import './work-ui.css';"))
    theme = theme.replace("@import 'tw-animate-css';", "@import 'tw-animate-css';\n@import './work-ui.css';");
  // Keep business CSS, theme mappings and local chat appearance intact.
  theme = theme.replace(/^  --(?:radius-(?:sm|md|lg|xl|2xl|3xl|4xl)|shadow-floating|text-form(?:--line-height)?):[^\n]*\n/gm, '');
  theme = theme.replace('--work-radius, 0.625rem', '--work-radius, 0.5rem');
  theme = theme
    .replace('@apply text-[13px];', '@apply text-form;')
    .replace('@apply text-sm;\n  }\n}', '@apply text-form;\n  }\n}');
  await output(path, theme);
  await output(
    resolve(directory, 'work-ui.json'),
    JSON.stringify(
      {
        schema: 1,
        version: '1.0.0',
        source: 'packages/work-ui',
        revision,
        adapters: hinted ? ['button-tooltip', 'keyboard-bindings'] : [],
        files,
      },
      null,
      2,
    ) + '\n',
  );
}
if (changed.length) {
  console.log((values.write ? '已同步 ' : '公共 UI 存在漂移：') + changed.length + ' 个文件');
  if (!values.write) {
    console.error(changed.join('\n'));
    console.error('运行 pnpm ui:sync；包含外部插件时添加 --plugins。');
    process.exitCode = 1;
  }
} else console.log('公共 UI 一致：宿主及 ' + targets.length + ' 份独立快照');
