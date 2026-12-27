// Run each phase serially so compilation cannot inflate the timing samples.
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { option } from './report.mjs';

const pnpm = process.env.npm_execpath;
if (!pnpm) throw Error('Use pnpm perf:check');
const exec = (cmd, args, env = {}) => execFileSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
const node = (...args) => exec(process.execPath, args);
// npm_execpath may name a standalone pnpm executable or its JS entry point.
const taskWithEnv = (args, env) =>
  /\.[mc]?js$/i.test(pnpm) ? exec(process.execPath, [pnpm, ...args], env) : exec(pnpm, args, env);
const task = (...args) => taskWithEnv(args);
const release = process.argv.includes('--release');
const count = option('samples', release ? 20 : 3);
if (!Number.isSafeInteger(+count) || +count < 1 || (release && +count < 20))
  throw Error('Invalid --samples. Release startup tests need 20 or more samples.');
task('generate');
task('lint');
node('--experimental-strip-types', '--test', ...globSync('tests/*.test.mts').sort());
exec('go', ['test', ...(release ? ['./...'] : ['./internal/...', './scripts/pack-frontend'])]);
if (release) {
  task('build', '-platform', 'darwin/arm64,darwin/universal,windows/amd64,windows/arm64,linux/amd64');
  task('check:windows');
  task('build:mobile');
  task('compress:mobile');
  task('size:check', '--release');
} else {
  taskWithEnv(['build:resources'], { WORK_NATIVE_BUILD: '1', WORK_EMBED_FRONTEND: '', WORK_WINDOWS_STORED: '' });
  task('size:check', '--resources-only');
}
task('analyze');
node('--test', '--test-concurrency=1', ...(release ? globSync('tests/browser/*.mjs').sort() : ['tests/browser/performance.mjs']));
task('perf:startup', '--samples=' + count, ...(release ? [] : ['--files=300']));
task('perf:chat', '--samples=' + (release ? 5 : count), ...(release ? [] : ['--messages=1000']));
task('perf:desktop');
if (release) {
  task('perf:chat', '--samples=5', '--messages=1000', '--renders');
  task('perf:native', '--samples=' + count);
  task('perf:native', '--samples=1', '--files=300', '--idle=60', '--name=native-idle');
  task('perf:native', '--samples=1', '--files=300', '--preview', '--name=native-preview');
  task('perf:mobile', '--samples=' + count, '--idle=65', '--enforce');
}
