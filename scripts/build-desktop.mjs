import { desktopGoEnv } from './desktop-go.mjs';
import { binaryPath } from 'mygo-cli';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordArtifacts } from './perf/artifacts.mjs';
import { hasMacIdentity } from './release/macos-sign.mjs';
import { prepareSDKArchive } from './sdk-archive.mjs';

const args = process.argv.slice(2);
function flag(name) {
  const i = args.findLastIndex(
    (arg) => arg === '-' + name || arg === '--' + name || arg.startsWith('-' + name + '=') || arg.startsWith('--' + name + '='),
  );
  if (i < 0) return;
  const arg = args[i];
  return arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[i + 1];
}
const explicit = flag('platform') !== undefined;
const native = () => execFileSync('go', ['env', 'GOOS', 'GOARCH'], { encoding: 'utf8' }).trim().split(/\s+/).join('/');
const targets = (flag('platform') ?? native()).split(',').map((t) => t.trim());
const out = flag('o') || 'build';
const enabled = (name) =>
  args.some((arg) => ['-' + name, '--' + name].some((key) => [key, key + '=true', key + '=1'].includes(arg)));
const includesWindows = targets.some((t) => t.startsWith('windows/'));
const embed = process.env.WORK_EMBED_FRONTEND === '1' || targets.some((t) => /^(ios|android)(\/|$)/.test(t));
const stored = includesWindows && !embed && process.env.WORK_WINDOWS_STORED !== '0' && !enabled('skip-installer');
let env = {
  ...(targets.every((t) => /^(darwin|linux|windows)\//.test(t)) ? desktopGoEnv() : process.env),
  WORK_NATIVE_BUILD: explicit ? '' : '1',
  WORK_EMBED_FRONTEND: embed ? '1' : '',
  WORK_WINDOWS_STORED: stored ? '1' : '',
};
const archiveSDK = !embed && targets.every((t) => /^(darwin|linux|windows)\//.test(t)) && env.WORK_SDK_ARCHIVE === '1';
if (archiveSDK) {
  env = prepareSDKArchive(env);
}
if (process.platform === 'darwin' && targets.some((t) => t.startsWith('darwin/')) && flag('sign') === undefined) {
  if (hasMacIdentity(env.WORK_MACOS_KEYCHAIN)) env.WORK_MACOS_SIGN = '1';
  else if (env.WORK_MACOS_SIGN === '1') throw Error('缺少 Work 固定签名证书，已停止构建。');
  else console.warn('未安装 Work 固定签名证书，本次本地构建使用临时签名。');
}
// Reuse the existing dist but refresh the generated digest when switching
// archive/embedded modes or architectures without running Vite again.
if (enabled('skip-build-command')) {
  execFileSync('go', ['run', './scripts/pack-frontend'], { env, stdio: 'inherit' });
}
const result = spawnSync(binaryPath(), ['build', ...args], { stdio: 'inherit', env });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
if (result.status === 0 && stored) {
  // NSIS already contains the stored transport. Keep portable builds small
  // too. Never replace an older build or a file from a different invocation.
  const transport = readFileSync('resources/windows/frontend.zip');
  const packed = readFileSync('build/frontend.zip');
  for (const arch of ['amd64', 'arm64']) {
    if (!targets.includes('windows/' + arch)) continue;
    const file = join(out, 'windows-' + arch, 'frontend.zip');
    if (!existsSync(file) || !readFileSync(file).equals(transport)) continue;
    const temp = file + '.' + process.pid;
    writeFileSync(temp, packed, { flag: 'wx' });
    renameSync(temp, file);
  }
}
if (result.status === 0 && !embed && targets.some((t) => /^(darwin|linux|windows)\//.test(t))) {
  recordArtifacts(out, targets, enabled('skip-dmg'), enabled('skip-installer'), archiveSDK);
}
