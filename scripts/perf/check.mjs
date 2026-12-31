// Run each phase serially so compilation cannot inflate the timing samples.
import { execFileSync } from 'node:child_process';
import { platforms } from '../release/catalog.mjs';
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
task('test:unit');
exec('go', ['test', ...(release ? ['./...'] : ['./internal/...', './scripts/build/pack-frontend'])]);
if (release) {
  task('build', '-platform', platforms.map(({ os, arch }) => os + '/' + arch).join(','));
  task('check:windows');
  task('build:mobile');
  task('compress:mobile');
  task('size:check', '--release');
} else {
  taskWithEnv(['build:resources'], { WORK_NATIVE_BUILD: '1', WORK_EMBED_FRONTEND: '', WORK_WINDOWS_STORED: '' });
  task('size:check', '--resources-only');
}
task('analyze');
if (release) task('test:browser');
else node('--test', '--test-concurrency=1', 'tests/browser/app/performance.test.mjs');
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
