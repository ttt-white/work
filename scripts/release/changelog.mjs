import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { platforms, assets, home, releases, repo, stable } from './catalog.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const hasHead = () => spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { stdio: 'ignore' }).status === 0;
const file = 'CHANGELOG.md';
const load = () => (existsSync(file) ? readFileSync(file, 'utf8') : '# Work 更新日志\n');
const sections = new Map([
  ['breaking', '不兼容变更'],
  ['feat', '新增功能'],
  ['fix', '问题修复'],
  ['perf', '性能优化'],
  ['docs', '文档'],
  ['other', '其他改进'],
]);

// Catalogued releases are stable X.Y.Z tags. Ignore preview tags, unrelated
// projects and tags outside this branch when choosing the previous release.
export function compareVersions(a, b) {
  if (!stable.test(a) || !stable.test(b)) throw Error('请输入正式版本号，例如 0.1.1');
  const x = a.split('.').map(BigInt),
    y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

export function changes(subjects) {
  const groups = new Map();
  for (const subject of subjects) {
    if (!subject || /^(?:Merge (?:branch|pull request)|orca checkpoint|(?:chore|build)\(release\):)/i.test(subject)) continue;
    const match = /^([a-z]+)(?:\([^)]+\))?(!)?:\s*(.+)$/iu.exec(subject);
    const type = match?.[2] ? 'breaking' : match?.[1]?.toLowerCase();
    const category = sections.has(type) ? type : 'other';
    const text = (match?.[3] ?? subject).trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (!text) continue;
    if (!groups.has(category)) groups.set(category, new Set());
    groups.get(category).add(text);
  }
  return Array.from(sections)
    .filter(([id]) => groups.has(id))
    .map(([id, name]) => '### ' + name + '\n\n' + Array.from(groups.get(id), (text) => '- ' + text).join('\n'))
    .join('\n\n');
}

function releaseHeadings(markdown) {
  const pattern = /^## (?:\[([\d.]+)\]|([\d.]+))(?:[ \t]+-[ \t]+(\d{4}-\d\d-\d\d))?(?:[ \t]*(（未发布）))?[ \t]*\r?$/gm;
  return Array.from(markdown.matchAll(pattern), (match) => ({
    version: match[1] ?? match[2],
    date: match[3],
    unpublished: Boolean(match[4]),
    bodyStart: match.index + match[0].length,
  }));
}

export function releaseSection(markdown, v) {
  const found = releaseHeadings(markdown).filter((heading) => heading.version === v);
  if (found.length > 1) throw Error('更新日志含有重复版本 ' + v);
  const match = found[0];
  if (!match) return;
  if (match.unpublished) throw Error('版本 ' + v + ' 已标记为未发布');
  const notes = markdown.slice(match.bodyStart).split(/^## /m)[0].trim();
  if (!notes) throw Error('更新日志不可留空 ' + v);
  return { notes, date: match.date };
}

function ensure(v) {
  if (!stable.test(v)) throw Error('请输入正式版本号，例如 0.1.1');
  const current = load();
  if (releaseSection(current, v)) return;
  // Tags are created before the build. A failed build must not hide its changes from the next release.
  const unpublished = new Set(
    releaseHeadings(current)
      .filter((h) => h.unpublished)
      .map((h) => h.version),
  );
  const initial = !hasHead();
  const previous = initial
    ? undefined
    : git('tag', '--merged', 'HEAD', '--list', 'v*')
        .split('\n')
        .map((s) => s.slice(1))
        .filter((n) => stable.test(n) && !unpublished.has(n) && compareVersions(n, v) < 0)
        .sort(compareVersions)
        .at(-1);
  const range = previous ? 'v' + previous + '..HEAD' : 'HEAD';
  const notes = initial
    ? '- 首次发布 Work ' + v + '。'
    : changes(git('log', '--no-merges', '--format=%s', range).split('\n')) || '- 更新 Work 至 ' + v + '。';
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const position = current.search(/^## /m);
  const at = position < 0 ? current.length : position;
  const next =
    current.slice(0, at).trimEnd() + '\n\n## [' + v + '] - ' + today + '\n\n' + notes + '\n\n' + current.slice(at).trimStart();
  writeFileSync(file, next.trimEnd() + '\n');
  console.log('已生成 ' + file + ' · v' + v + '（' + (initial ? '首次提交' : range) + '）');
}

export function releaseNotes(v) {
  const entry = releaseSection(load(), v);
  if (!entry) throw Error('缺少 v' + v + ' 更新日志');
  const names = assets(v);
  const download = (text, f) => '[' + text + '](' + releases + '/download/v' + v + '/' + f + ')';
  return [
    '[访问官网](' + home + ') · [命令行工具与安装说明](' + home + '#downloads) · ' + download('SHA-256 校验值', names.sums),
    '',
    '| 桌面版 | 下载 |',
    '| --- | --- |',
    ...platforms.map(
      ({ os, arch, target }) =>
        '| ' +
        { darwin: 'macOS', windows: 'Windows 10 / 11', linux: 'Linux' }[os] +
        ' | ' +
        download(os === 'darwin' && arch === 'arm64' ? 'Apple 芯片' : arch === 'amd64' ? 'x64' : 'ARM64', names.desktop[target]) +
        ' |',
    ),
    '',
    download('Windows x64 无界面主机', names.host) + ' · ' + download('主机安装脚本（由 Mac 向导生成配置）', names.hostInstaller),
    '',
    download('插件开发包', names.plugin) + ' · ' + download('Linux 中继工具包', names.relay),
    '',
    'macOS 使用临时签名（ad-hoc），未经 Apple 公证，首次打开可能需要在系统设置中允许。Windows 安装器没有 Authenticode 签名；安装前请核对来源和校验值。Windows 无界面主机无需 WebView2，使用 Mac 的远程主机向导完成安装和配对。',
    ...(platforms.some((p) => p.os === 'linux')
      ? [download('Linux install.sh', 'install.sh') + ' 与对应 tar.gz 放在同一目录后运行 sh install.sh。']
      : []),
    '',
    '## 更新内容',
    '',
    entry.notes,
    '',
    '[全部更新日志](https://github.com/' + repo + '/blob/v' + v + '/CHANGELOG.md)',
  ].join('\n');
}

// A beta identifies a development build only. Keep release assets and tags stable-only.
function compareBuilds(next, previous) {
  const parse = (value) => {
    const match = /^([0-9.]+)(?:-beta\.([1-9]\d*))?$/.exec(value);
    if (!match || !stable.test(match[1])) throw Error('版本号须为 X.Y.Z 或 X.Y.Z-beta.N');
    return [match[1], match[2] ? BigInt(match[2]) : null];
  };
  const [a, x] = parse(next);
  const [b, y] = parse(previous);
  return compareVersions(a, b) || (x === y ? 0 : x === null || (y !== null && x > y) ? 1 : -1);
}

function main([command, arg]) {
  const metadata = JSON.parse(readFileSync('package.json', 'utf8'));
  const v = metadata.version;
  if (command === 'prepare') {
    const next = arg?.replace(/^v/, '');
    if (!stable.test(next) || compareBuilds(next, v) <= 0) throw Error('新版本必须高于 ' + v);
    if (git('tag', '--list', 'v' + next)) throw Error('该版本标签已存在');
    ensure(next);
    metadata.version = next;
    writeFileSync('package.json', JSON.stringify(metadata, null, 2) + '\n');
  } else if (command === 'staged') {
    const staged = JSON.parse(git('show', ':package.json')).version;
    const original = hasHead() ? JSON.parse(git('show', 'HEAD:package.json')).version : undefined;
    if (staged === original) return;
    const order = compareBuilds(staged, original ?? staged);
    if (original && order <= 0) throw Error('版本号必须递增');
    if (!stable.test(staged)) return;
    if (git('diff', '--name-only', '--', file) || git('ls-files', '--others', '--exclude-standard', '--', file))
      throw Error('请先暂存更新日志中的本地修改');
    if (!releaseSection(load(), staged)) {
      ensure(staged);
      git('add', '--', file);
    }
  } else if (command === 'ensure') {
    if (arg && arg !== 'v' + v) throw Error('标签 ' + arg + ' 与 package.json 的版本 ' + v + ' 不匹配');
    ensure(v);
  } else if (command === 'notes') {
    console.log(releaseNotes(v));
  } else throw Error('请选择 prepare、staged、ensure 或 notes');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
