import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assets, platforms, version } from './catalog.mjs';
import { takeMacCredentials, withMacKeychain } from './macos-keychain.mjs';
import { verifyMacApp, verifyMacUpdate } from './macos-sign.mjs';
import { digest, releaseDir, verifyRelease } from './verify.mjs';

const key = process.env.MYGO_UPDATER_PRIVATE_KEY;
delete process.env.MYGO_UPDATER_PRIVATE_KEY;
if (!key?.trim()) throw Error('请为此构建提供 MYGO_UPDATER_PRIVATE_KEY，未签名的包不会发布。');
if (process.platform !== 'darwin') throw Error('完整发布需要 macOS、Xcode 和 NSIS，请使用 GitHub 的 Release 工作流。');
const credentials = takeMacCredentials(process.env);
const run = (cmd, args, options) => execFileSync(cmd, args, { stdio: 'inherit', ...options });
if (!process.env.DEVELOPER_DIR && existsSync('/Applications/Xcode.app/Contents/Developer')) {
  process.env.DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer';
}
run('makensis', ['-VERSION']);
run('node', [
  'scripts/release/changelog.mjs',
  'ensure',
  ...(process.env.GITHUB_REF_TYPE === 'tag' ? [process.env.GITHUB_REF_NAME] : []),
]);
const files = assets();
mkdirSync('build/releases', { recursive: true });
const staging = mkdtempSync('build/releases/.stage-');
const out = join(staging, 'platforms');
const dist = join(staging, 'assets');
mkdirSync(dist);
const copy = (folder, name) => copyFileSync(join(folder, name), join(dist, name));

// Build and validate resources before passing the signing key to MyGo. Keep
// the packaged frontend identical in fresh installs and automatic updates.
run('pnpm', ['generate']);
run('pnpm', ['plugin:pack']);
run('sh', ['deploy/work-relay/build.sh']);
run('pnpm', ['build:cli', '--all']);
run('pnpm', ['build:web']);
withMacKeychain(credentials, (keychain) => {
  const signingEnv = { ...process.env, WORK_MACOS_SIGN: '1', WORK_MACOS_RELEASE: '1', WORK_MACOS_KEYCHAIN: keychain };
  // Run with the imported identity, rather than silently skipping the native
  // regression in CI's earlier test step before the certificate is available.
  run('node', ['--experimental-strip-types', '--test', 'tests/macos-signing.test.mts'], { env: signingEnv });
  run(
    'node',
    [
      'scripts/build-desktop.mjs',
      '-platform',
      platforms.map(({ os, arch }) => os + '/' + arch).join(','),
      '-skip-build-command',
      '-o',
      out,
    ],
    {
      env: {
        ...signingEnv,
        WORK_WINDOWS_STORED: '0',
        MYGO_UPDATER_PRIVATE_KEY: key,
      },
    },
  );
});
run('node', ['scripts/check-windows.mjs', out]);
for (const { target, os, arch } of platforms) {
  const folder = join(out, target);
  const manifest = 'update-' + target + '.json';
  const archive = 'work-' + version + '-' + target + '.tar.gz';
  copy(folder, manifest);
  copy(folder, archive);
  if (os !== 'linux') copy(folder, files.desktop[target]);
  if (os === 'linux') {
    copy(folder, 'work_' + version + '_' + arch + '.deb');
    copy(folder, 'work-' + version + '-1.' + (arch === 'amd64' ? 'x86_64' : 'aarch64') + '.rpm');
  }
  if (os === 'darwin') {
    verifyMacApp(join(folder, 'Work.app'), { distribution: true });
    verifyMacUpdate(join(dist, archive), { distribution: true });
    run('hdiutil', ['verify', join(folder, files.desktop[target])], { stdio: 'ignore' });
  }
  for (const delta of JSON.parse(readFileSync(join(folder, manifest), 'utf8')).deltas ?? []) {
    copy(folder, 'work-' + delta.from + '-to-' + version + '-' + target + '.delta');
  }
  const binary = os === 'windows' ? 'work.exe' : 'work';
  const src = join(staging, 'cli-' + target);
  mkdirSync(src);
  copyFileSync(join('resources', target, 'bin', binary), join(src, binary));
  copyFileSync('scripts/release/CLI.md', join(src, 'README.md'));
  copyFileSync('resources/licenses/orca.txt', join(src, 'orca-LICENSE.txt'));
  run('zip', ['-q', '-X', resolve(dist, files.cli[target]), binary, 'README.md', 'orca-LICENSE.txt'], { cwd: src });
}
copy(join(out, 'linux-amd64'), 'install.sh');
copy(join(out, 'windows-amd64'), 'install.ps1');
copy('build/plugins', files.plugin);
copy('build/remote', files.relay);
const hashes = readdirSync(dist)
  .sort()
  .map((name) => digest(join(dist, name)) + '  ' + name);
writeFileSync(join(dist, files.sums), hashes.join('\n') + '\n');
verifyRelease(dist);
// A failed build must never replace an already verified distribution.
if (existsSync(releaseDir)) renameSync(releaseDir, join(staging, 'previous'));
renameSync(dist, releaseDir);
console.log('已生成 ' + releaseDir);
