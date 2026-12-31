// Jobs exchange explicit outputs with receipts binding every byte to one
// source commit and one prepared frontend. Receipts are never published.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyTree } from '../perf/artifacts.mjs';
import { sourceDigest } from '../perf/fingerprint.mjs';
import { assets, platforms, version } from './catalog.mjs';
import { verifyMacApp, verifyMacUpdate } from './macos-sign.mjs';
import { digest, releaseDir, verifyRelease } from './verify.mjs';
import { buildHost } from '../build/build-host.mjs';

export const groups = [...new Set(platforms.map((p) => p.os))];
export const preparedDir = 'build/release-prepared';
export const partsDir = 'build/release-parts';
const partPath = (kind) => join(partsDir, 'work-part-' + kind);
const run = (cmd, args, options) => execFileSync(cmd, args, { stdio: 'inherit', ...options });
export const sourceCommit = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const files = assets();
const hash = /^[a-f0-9]{64}$/;
// SDK generation can normalize its receipt and rebuild checked-in UI bundles.
// Transfer only these generated files, never a source tree or dependencies.
export const preparedFiles = [
  'src/mygo.ts',
  'build/.work-build/web.json',
  'build/frontend.zip',
  ...[
    'ui-build.json',
    'src/THIRD-PARTY.md',
    'src/page.js',
    'src/page.css',
    'src/panel.js',
    'src/panel.css',
    'src/notebook.react.mjs',
  ].map((name) => 'packages/plugin-sdk/' + name),
];

export function inventory(dir, prefix = '') {
  const entries = {};
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name);
    const relative = prefix + name;
    const stat = lstatSync(file);
    assert(!stat.isSymbolicLink(), 'Symlink in build artifact: ' + relative);
    if (stat.isDirectory()) Object.assign(entries, inventory(file, relative + '/'));
    else {
      assert(stat.isFile(), 'Non-file build artifact: ' + relative);
      entries[relative] = digest(file);
    }
  }
  return entries;
}
export function sealPart(dir, kind, source, frontend) {
  assert(!existsSync(join(dir, 'receipt.json')), 'Build receipt already exists');
  assert(hash.test(frontend), 'Invalid frontend digest');
  const receipt = { schema: 1, kind, source, version, frontend, files: inventory(dir) };
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
}
export function verifyPart(dir, kind, source) {
  assert(lstatSync(dir).isDirectory() && !lstatSync(dir).isSymbolicLink(), 'Expected artifact directory');
  const actual = inventory(dir);
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  assert.equal(receipt.schema, 1, 'Unknown receipt schema');
  assert.equal(receipt.kind, kind, 'Wrong artifact kind');
  assert.equal(receipt.source, source, 'Mixed source commits');
  assert.equal(receipt.version, version, 'Mixed release versions');
  assert(hash.test(receipt.frontend), 'Invalid frontend digest');
  delete actual['receipt.json'];
  assert.deepEqual(actual, receipt.files, 'Missing, extra or modified build files');
  return receipt;
}
function macOS() {
  assert.equal(process.platform, 'darwin', 'Release builds require macOS and Xcode');
  if (!process.env.DEVELOPER_DIR && existsSync('/Applications/Xcode.app/Contents/Developer')) {
    process.env.DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer';
  }
}
function copy(source, destination) {
  mkdirSync(resolve(destination, '..'), { recursive: true });
  cpSync(source, destination, { recursive: true, errorOnExist: true, force: false });
}
export function prepareRelease() {
  macOS();
  assert(!existsSync(preparedDir) && !existsSync(partPath('common')), 'Use a clean prepared/parts directory');
  run('node', [
    'scripts/release/changelog.mjs',
    'ensure',
    ...(process.env.GITHUB_REF_TYPE === 'tag' ? [process.env.GITHUB_REF_NAME] : []),
  ]);
  run('pnpm', ['generate']);
  run('pnpm', ['plugin:pack']);
  run('sh', ['deploy/work-relay/build.sh']);
  run('pnpm', ['build:web']);
  run('go', ['run', './scripts/build/pack-frontend']);
  for (const name of ['dist', ...preparedFiles]) {
    copy(name, join(preparedDir, name));
  }
  const source = sourceCommit();
  const frontend = digest('build/frontend.zip');
  sealPart(preparedDir, 'prepared', source, frontend);
  const common = partPath('common');
  copy('build/plugins/' + files.plugin, join(common, files.plugin));
  copy('build/remote/' + files.relay, join(common, files.relay));
  sealPart(common, 'common', source, frontend);
}
export function restorePrepared() {
  const receipt = verifyPart(preparedDir, 'prepared', sourceCommit());
  const names = Object.keys(receipt.files);
  assert(names.includes('dist/.vite/manifest.json'), 'Missing Vite manifest');
  for (const name of preparedFiles) {
    assert(names.includes(name), 'Missing prepared file: ' + name);
  }
  for (const name of names) {
    assert(!name.split('/').some((part) => !part || part === '.' || part === '..'), 'Invalid prepared path');
    assert(name.startsWith('dist/') || preparedFiles.includes(name), 'Unexpected prepared file: ' + name);
  }
  assert.equal(receipt.frontend, digest(join(preparedDir, 'build/frontend.zip')), 'Prepared frontend mismatch');
  assert(!existsSync('dist'), 'Remove stale dist before restoring prepared files');
  for (const name of names) {
    mkdirSync(resolve(name, '..'), { recursive: true });
    copyFileSync(join(preparedDir, name), name);
  }
  return receipt;
}
export async function buildPlatform(os, key, { warm = false, prepared = false } = {}) {
  assert(groups.includes(os), 'Unknown platform: ' + os);
  macOS();
  if (!warm) assert(key?.trim(), 'MYGO_UPDATER_PRIVATE_KEY is required for signed release builds');
  const receipt = prepared ? verifyPart(preparedDir, 'prepared', sourceCommit()) : restorePrepared();
  assert.equal(verifyTree('build', 'web', 'dist', sourceDigest()), undefined, 'Prepared frontend has different source inputs');
  if (os === 'windows' && !warm) run('makensis', ['-VERSION']);
  run('pnpm', [
    'build:cli',
    '--targets',
    platforms
      .filter((p) => p.os === os)
      .map((p) => p.target)
      .join(','),
  ]);
  mkdirSync('build/releases', { recursive: true });
  const staging = mkdtempSync('build/releases/.stage-' + os + '-');
  const out = join(staging, 'platforms');
  const selected = platforms.filter((p) => p.os === os);
  const env = { ...process.env, WORK_MACOS_SIGN: '1', WORK_WINDOWS_STORED: '0' };
  delete env.MYGO_UPDATER_PRIVATE_KEY;
  if (!warm) env.MYGO_UPDATER_PRIVATE_KEY = key;
  run(
    'node',
    [
      'scripts/build/build-desktop.mjs',
      '-platform',
      selected.map((p) => os + '/' + p.arch).join(','),
      '-skip-build-command',
      ...(warm ? ['-skip-dmg', '-skip-installer'] : []),
      '-o',
      out,
    ],
    { env },
  );
  assert.equal(digest('build/frontend.zip'), receipt.frontend, 'Platform changed the prepared frontend');
  if (warm) return;
  if (os === 'windows') run('node', ['scripts/check/check-windows.mjs', out, ...selected.map((p) => p.arch)]);
  const dist = partPath(os);
  mkdirSync(dist, { recursive: true });
  assert.equal(readdirSync(dist).length, 0, 'Platform part must be empty');
  const asset = (folder, name) => copyFileSync(join(folder, name), join(dist, name));
  for (const { target, arch } of selected) {
    const folder = join(out, target);
    const manifest = 'update-' + target + '.json';
    const archive = 'work-' + version + '-' + target + '.tar.gz';
    asset(folder, manifest);
    asset(folder, archive);
    if (os !== 'linux') asset(folder, files.desktop[target]);
    if (os === 'linux') {
      asset(folder, 'work_' + version + '_' + arch + '.deb');
      asset(folder, 'work-' + version + '-1.' + (arch === 'amd64' ? 'x86_64' : 'aarch64') + '.rpm');
    }
    if (os === 'darwin') {
      verifyMacApp(join(folder, 'Work.app'));
      verifyMacUpdate(join(dist, archive));
      run('hdiutil', ['verify', join(folder, files.desktop[target])], { stdio: 'ignore' });
    }
    for (const delta of JSON.parse(readFileSync(join(folder, manifest), 'utf8')).deltas ?? []) {
      asset(folder, 'work-' + delta.from + '-to-' + version + '-' + target + '.delta');
    }
    const binary = os === 'windows' ? 'work.exe' : 'work';
    const src = join(staging, 'cli-' + target);
    mkdirSync(src);
    copyFileSync(join('resources', target, 'bin', binary), join(src, binary));
    copyFileSync('scripts/release/CLI.md', join(src, 'README.md'));
    copyFileSync('LICENSE', join(src, 'LICENSE'));
    copyFileSync('resources/licenses/orca.txt', join(src, 'orca-LICENSE.txt'));
    run('zip', ['-q', '-X', resolve(dist, files.cli[target]), binary, 'README.md', 'LICENSE', 'orca-LICENSE.txt'], { cwd: src });
  }
  if (os === 'linux') asset(join(out, 'linux-amd64'), 'install.sh');
  if (os === 'windows') asset(join(out, 'windows-amd64'), 'install.ps1');
  if (os === 'windows') await buildHost({ out: dist, key });
  sealPart(dist, os, sourceCommit(), receipt.frontend);
}
export function collectParts(root, destination, source = sourceCommit()) {
  const kinds = ['common', ...groups];
  assert.deepEqual(
    readdirSync(root).sort(),
    kinds.map((kind) => 'work-part-' + kind).sort(),
    'Expected exactly ' + kinds.length + ' release parts for selected targets',
  );
  const seen = new Set();
  let frontend;
  const copies = [];
  for (const kind of kinds) {
    const dir = join(root, 'work-part-' + kind);
    const receipt = verifyPart(dir, kind, source);
    frontend ??= receipt.frontend;
    assert.equal(receipt.frontend, frontend, 'Mixed frontend builds');
    for (const name of Object.keys(receipt.files)) {
      assert(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) && name !== files.sums, 'Invalid release asset: ' + name);
      assert(!seen.has(name), 'Duplicate release asset: ' + name);
      seen.add(name);
      copies.push([join(dir, name), join(destination, name)]);
    }
  }
  mkdirSync(destination, { recursive: true });
  assert.equal(readdirSync(destination).length, 0, 'Release destination must be empty');
  for (const [src, dest] of copies) copyFileSync(src, dest);
  writeFileSync(
    join(destination, files.sums),
    [...seen]
      .sort()
      .map((name) => digest(join(destination, name)) + '  ' + name)
      .join('\n') + '\n',
  );
}
export function assembleRelease(root = partsDir) {
  mkdirSync('build/releases', { recursive: true });
  const staging = mkdtempSync('build/releases/.stage-assemble-');
  const dist = join(staging, 'assets');
  collectParts(root, dist);
  verifyRelease(dist);
  if (existsSync(releaseDir)) renameSync(releaseDir, join(staging, 'previous'));
  renameSync(dist, releaseDir);
  console.log('已生成 ' + releaseDir);
}
