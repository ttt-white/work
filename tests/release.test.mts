import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import mygoConfig from '../mygo.config.ts';
import { assets, platforms, releases, sdk, version } from '../scripts/release/catalog.mjs';
import { changes, compareVersions, releaseNotes, releaseSection } from '../scripts/release/changelog.mjs';
import { takeMacCredentials } from '../scripts/release/macos-keychain.mjs';

test('仅在团队签名构建中启用打包前签名，保留开发身份和更新公钥', async (t) => {
  const previous = process.env.WORK_MACOS_SIGN;
  t.after(() => {
    if (previous === undefined) delete process.env.WORK_MACOS_SIGN;
    else process.env.WORK_MACOS_SIGN = previous;
  });
  delete process.env.WORK_MACOS_SIGN;
  const local = await mygoConfig({ command: 'build' });
  assert.equal(local.macos?.signCommand, undefined);
  process.env.WORK_MACOS_SIGN = '1';
  const release = await mygoConfig({ command: 'build' });
  assert.equal(release.macos?.signCommand, 'node scripts/release/macos-sign.mjs %1');
  assert.equal(release.identifier, 'com.ttjl.work');
  assert.deepEqual(release.updates, local.updates);
  assert.equal((await mygoConfig({ command: 'dev' })).macos?.signCommand, undefined);
});

test('仅允许本机使用已安装的签名身份，CI 拒绝缺失、损坏或不完整的凭据', () => {
  assert.equal(takeMacCredentials({}), undefined);
  const password = 'a'.repeat(64);
  const p12 = Buffer.from('test fixture').toString('base64');
  for (const [certificate, pass] of [
    ['', ''],
    [p12, ''],
    ['', password],
    ['bad!', password],
    [p12, password + '\nquit'],
  ]) {
    const env = { GITHUB_ACTIONS: 'true', WORK_MACOS_CERTIFICATE_P12: certificate, WORK_MACOS_CERTIFICATE_PASSWORD: pass };
    assert.throws(() => takeMacCredentials(env), /签名证书|WORK_MACOS_CERTIFICATE/);
    assert.deepEqual(env, { GITHUB_ACTIONS: 'true' });
  }
  const env = { GITHUB_ACTIONS: 'true', WORK_MACOS_CERTIFICATE_P12: p12, WORK_MACOS_CERTIFICATE_PASSWORD: password };
  assert.deepEqual(takeMacCredentials(env), { p12, password });
  assert.deepEqual(env, { GITHUB_ACTIONS: 'true' });
});

test('比较正式版本，拒绝预览标签、非法版本和前导零', () => {
  assert.equal(compareVersions('0.10.0', '0.9.12'), 1);
  assert.equal(compareVersions('1.1.0', '1.1.0'), 0);
  assert.equal(compareVersions('2.0.0', '11.0.0'), -1);
  for (const bad of ['1.1', 'v1.1.1', '1.1.1-beta', '01.1.0', 'a.b.c', '1.0.1\n'])
    assert.throws(() => compareVersions(bad, '0.0.0'));
});

test('分类、转义和去重，忽略合并、版本提交及内部检查点', () => {
  const body = changes([
    'feat(ui): 工具包',
    'fix: <标题> & 内容',
    'feat: 工具包',
    'chore(release): 0.9.2',
    'Merge pull request #1',
    'orca checkpoint 1',
    'perf: 缩短启动时间',
    'feat(api)!: 新协议',
    '未分类提交',
  ]);
  assert.equal(
    body,
    '### 不兼容变更\n\n- 新协议\n\n### 新增功能\n\n- 工具包\n\n### 问题修复\n\n- &lt;标题&gt; &amp; 内容\n\n### 性能优化\n\n- 缩短启动时间\n\n### 其他改进\n\n- 未分类提交',
  );
});

test('只提取选定版本，拒绝空白与重复日志', () => {
  const markdown = '## [0.1.2] - 2026-12-28\r\n\r\n### 新增功能\r\n\r\n- 工具包\r\n\r\n## 0.1.0\r\n初版';
  assert.deepEqual(releaseSection(markdown, '0.1.2'), { date: '2026-12-28', notes: '### 新增功能\r\n\r\n- 工具包' });
  assert.equal(releaseSection(markdown, '0.1.1'), undefined);
  assert.throws(() => releaseSection(markdown + '\n## [0.1.2]\n重复', '0.1.2'), /重复版本/);
  assert.throws(() => releaseSection('## 0.1.2\n\n## 0.1.1\n- 初版', '0.1.2'), /不可留空/);
});

test('六种桌面下载、六种 CLI 及单独版本的 SDK 与发布说明一致', () => {
  const releaseVersion = version.includes('-beta.') ? '0.2.2' : version;
  if (releaseVersion !== version) assert.throws(() => assets(version));
  const names = assets(releaseVersion);
  assert.equal(platforms.length, 6);
  assert.equal(new Set([...Object.values(names.desktop), ...Object.values(names.cli)]).size, 12);
  assert.equal(names.plugin, 'work-plugin-' + sdk.version + '.zip');
  assert.equal(assets('0.1.2', '1.5.0').plugin, 'work-plugin-1.5.0.zip');
  assert.throws(() => assets('v0.1.0'));
  const notes = releaseNotes(releaseVersion);
  assert.match(notes, /Apple 签发的 Developer ID Application 证书，未经 Apple 公证/);
  for (const file of [...Object.values(names.desktop), names.plugin, names.relay, names.sums, 'install.sh']) {
    assert(notes.includes(releases + '/download/v' + releaseVersion + '/' + file + ')'), file);
  }
});

function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'work-changelog-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // A hook can set Git variables for the real repository. Isolate the fixture.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args: string[]) => run('git', args);
  const release = (...args: string[]) => run(process.execPath, [resolve('scripts/release/changelog.mjs'), ...args]);
  const save = (file: string, value: string) => writeFileSync(join(cwd, file), value);
  const read = () => readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8');
  const metadata = (version: string) => {
    save('package.json', JSON.stringify({ version }));
    git('add', 'package.json');
  };
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.name', 'Work test');
  git('config', 'user.email', 'work@example.invalid');
  let head = '';
  const change = (title: string) => {
    head = git('commit-tree', git('write-tree'), ...(head ? ['-p', head] : []), '-m', title);
    git('update-ref', 'HEAD', head);
  };
  return { git, release, save, read, metadata, change };
}

test('首次提交无 HEAD 也可生成日志，版本重复或回退不会覆盖日志', (t) => {
  const { metadata, release, git, read, change } = project(t);
  metadata('0.1.0');
  release('staged');
  assert.match(git('show', ':CHANGELOG.md'), /首次发布 Work 0.1.0/);
  change('feat: 初版');
  const first = read();
  release('ensure', 'v0.1.0');
  assert.equal(read(), first);
  assert.throws(() => release('ensure', 'v0.2.0'), /不匹配/);
  assert.throws(() => release('prepare', '0.1.0'), /新版本必须高于/);
  metadata('0.0.1');
  assert.throws(() => release('staged'), /必须递增/);
  assert.equal(read(), first);
});

test('仅收集上次可达的稳定版之后的改动，支持准备版本和直接暂存版本号', (t) => {
  const { metadata, release, git, read, change, save } = project(t);
  metadata('0.1.0');
  release('staged');
  change('feat: 旧功能');
  git('tag', 'v0.1.0');
  change('feat: 导出工作区');
  git('tag', 'v0.1.1-beta.1');
  change('fix: 选择目录');
  release('prepare', 'v0.1.1');
  const entry = releaseSection(read(), '0.1.1');
  assert.equal(entry.notes, '### 新增功能\n\n- 导出工作区\n\n### 问题修复\n\n- 选择目录');
  git('add', 'package.json', 'CHANGELOG.md');
  release('staged');
  change('chore(release): 0.1.1');
  git('tag', 'v0.1.1');
  change('perf: 资源加载');
  metadata('0.2.0');
  save('CHANGELOG.md', read() + '\n未暂存的修改');
  assert.throws(() => release('staged'), /请先暂存/);
  git('restore', 'CHANGELOG.md');
  release('staged');
  assert.equal(releaseSection(git('show', ':CHANGELOG.md'), '0.2.0').notes, '### 性能优化\n\n- 资源加载');
});

test('准备版本时跨过连续未发布的标签，保留此前的功能和每次修复', (t) => {
  const { metadata, release, git, read, change, save } = project(t);
  metadata('0.1.1');
  change('feat: 已交付的功能');
  git('tag', 'v0.1.1');
  change('feat: Git 图谱');
  git('tag', 'v0.2.0');
  change('fix(git): 二分定位');
  metadata('0.2.1');
  change('chore(release): 0.2.1');
  git('tag', 'v0.2.1');
  change('fix(release): macOS 签名');
  const history = [
    '## [0.2.1] - 2026-12-28（未发布）',
    '签名中断。',
    '## 0.2.0 （未发布）',
    '测试未通过。',
    '## [0.1.1] - 2026-12-28',
    '版本列表支持按「（未发布）」筛选。',
  ].join('\r\n');
  save('CHANGELOG.md', history);
  assert.throws(() => release('notes'), /0\.2\.1 已标记为未发布/);
  assert.throws(() => release('ensure', 'v0.2.1'), /0\.2\.1 已标记为未发布/);
  assert.equal(read(), history);

  release('prepare', '0.2.2');
  const notes = releaseSection(read(), '0.2.2').notes;
  assert.equal(notes, '### 新增功能\n\n- Git 图谱\n\n### 问题修复\n\n- macOS 签名\n- 二分定位');
  assert(read().endsWith(history + '\n'));
  const edited = read().replace(notes, '手工整理的更新说明。');
  save('CHANGELOG.md', edited);
  release('ensure', 'v0.2.2');
  assert.equal(read(), edited);
});

test('所有可达标签均未发布时，暂存版本号会从首次提交收集改动', (t) => {
  const { metadata, release, git, change, save } = project(t);
  metadata('0.1.0');
  change('feat: 初版');
  git('tag', 'v0.1.0');
  change('fix: 安装修复');
  save('CHANGELOG.md', '## [0.1.0] - 2026-12-28（未发布）\n\n构建中断。\n');
  git('add', 'CHANGELOG.md');
  metadata('0.1.1');
  release('staged');
  const notes = releaseSection(git('show', ':CHANGELOG.md'), '0.1.1').notes;
  assert.equal(notes, '### 新增功能\n\n- 初版\n\n### 问题修复\n\n- 安装修复');
});

test('beta 递增时不创建正式发布说明，允许同版本转正式', (t) => {
  const { metadata, release, change, read } = project(t);
  metadata('0.2.2');
  release('staged');
  change('feat: stable');
  const before = read();
  metadata('0.3.0-beta.1');
  release('staged');
  change('feat: preview');
  assert.equal(read(), before);
  assert.throws(() => release('ensure', 'v0.3.0-beta.1'));
  metadata('0.3.0-beta.0');
  assert.throws(() => release('staged'));
  metadata('0.3.0-beta.2');
  release('staged');
  change('fix: preview');
  metadata('0.3.0-beta.1');
  assert.throws(() => release('staged'));
  metadata('0.3.0');
  release('staged');
  assert.ok(releaseSection(read(), '0.3.0'));
});
