// Native startup uses a disposable source copy. No instrumentation or new RPC
// is compiled into a normal package, and no existing user profile is opened.
import { execFileSync, spawn } from 'node:child_process';
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { option, report, samples, stats } from './report.mjs';

const source = resolve(option('source', '.'));
const scenarios = option('files', '0,300,30000').split(',').map(Number);
const count = samples(20);
const idle = Number(option('idle', '0'));
const preview = process.argv.includes('--preview');
const name = option('name', 'native');
const variants = option('variants', 'default').split(',');
const configurations = {
  default: {},
  baseline: { WORK_SDK_ARCHIVE: '0', WORK_FRONTEND_COMPRESS_ENTRY: '0' },
  sdk: { WORK_SDK_ARCHIVE: '1', WORK_FRONTEND_COMPRESS_ENTRY: '0' },
  entry: { WORK_SDK_ARCHIVE: '0', WORK_FRONTEND_COMPRESS_ENTRY: '1' },
  both: { WORK_SDK_ARCHIVE: '1', WORK_FRONTEND_COMPRESS_ENTRY: '1' },
};
if (new Set(variants).size !== variants.length || variants.some((v) => !Object.hasOwn(configurations, v)))
  throw Error('Invalid native comparison variants');
if (process.platform !== 'darwin')
  throw Error('The native macOS runner requires macOS. Other platforms can use perf:desktop --pids=...');
if (
  !/^[a-z0-9_-]+$/i.test(name) ||
  !Number.isInteger(idle) ||
  idle < 0 ||
  scenarios.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 30000)
)
  throw Error('Invalid performance options');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'work-perf-')));
const copy = join(root, 'app');
const results = [];
function prepare() {
  mkdirSync(copy);
  for (const file of [
    'src',
    'scripts',
    'cmd',
    'internal',
    'packages/plugin-sdk',
    'packages/work-ui',
    'resources',
    'public',
    'main.go',
    'go.mod',
    'go.sum',
    'index.html',
    'mygo.config.ts',
    'vite.config.ts',
    'vite.mobile.config.ts',
    'package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'tsconfig.json',
    'tsconfig.app.json',
    'tsconfig.node.json',
  ]) {
    if (!existsSync(join(source, file))) continue;
    cpSync(join(source, file), join(copy, file), {
      recursive: true,
      filter: (p) => !['.build', 'node_modules', 'frontend.zip'].includes(basename(p)) && !/resources\/[^/]+\/bin$/.test(p),
    });
  }
  // A comparison revision can have a different lockfile. Keep its package
  // manager from pruning dependencies used by the active working tree.
  cpSync(resolve('node_modules'), join(copy, 'node_modules'), {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
  });
  for (const ext of ['go', 'js'])
    cpSync(
      new URL('./native-probe.' + ext + '.txt', import.meta.url),
      join(copy, 'internal/backend/native-probe.' + ext + (ext === 'js' ? '.txt' : '')),
    );
  function change(file, key, value) {
    const target = join(copy, file);
    const before = readFileSync(target, 'utf8');
    if (!before.includes(key)) throw Error('Missing native probe insertion point ' + key);
    writeFileSync(target, before.replace(key, value));
  }
  change('mygo.config.ts', "identifier: 'com.ttjl.work'", "identifier: 'com.ttjl.work.perftest'");
  change('internal/backend/app.go', 'mygo.App.WhenReady(func() {', 'mygo.App.WhenReady(func() {\n perfMark("ready")');
  change(
    'internal/backend/app.go',
    'mygo.App.SetLanguages(',
    'mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)\n mygo.App.SetLanguages(',
  );
  change(
    'internal/backend/app.go',
    'w := mygo.NewWindow(options)',
    'perfMark("window")\n options.DisableFocus=true\n options.AlwaysOnTop=true\n options.IgnoreMouseEvents=true\n options.Opacity=0.01\n options.Page.PreloadScript=perfPreload\n w := mygo.NewWindow(options)\n w.Page().OnDidFinishLoad(func(){perfMark("load")})',
  );
  change('src/main.tsx', 'createRoot(document', "performance.mark('work-main');createRoot(document");
  change('src/chat/store.tsx', 'function createChatStore() {', "function createChatStore() {performance.mark('work-store');");
  change(
    'src/chat/store.tsx',
    'function applyWorkspaceSelection(workspace: Workspace) {',
    "function applyWorkspaceSelection(workspace: Workspace) {performance.mark('work-selection');",
  );
  for (const variant of variants) {
    execFileSync('pnpm', ['build', '-sign', '-', '-skip-dmg', '-skip-installer', '-o', 'build/perf-' + variant], {
      cwd: copy,
      stdio: 'inherit',
      env: { ...process.env, WORK_MACOS_SIGN: '', ...configurations[variant] },
    });
  }
}
function project(files) {
  const dir = join(root, 'workspace-' + files);
  mkdirSync(dir, { recursive: true });
  if (files) {
    for (let i = 0; i < files; i++) {
      const folder = join(dir, 'folder' + Math.floor(i / 200));
      if (!(i % 200)) mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'file' + i + '.ts'), 'export const n = ' + i + ';\n');
    }
    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['add', '.'],
      ['-c', 'user.name=Benchmark', '-c', 'user.email=benchmark@example.invalid', 'commit', '-qm', 'Fixture'],
    ])
      execFileSync('git', args, {
        cwd: dir,
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
      });
  }
  if (preview) {
    cpSync(join(copy, 'resources/icon.png'), join(dir, 'probe.png'));
    writeFileSync(join(dir, 'probe.pdf'), '%PDF-1.7\n% binary transfer test\n' + 'x'.repeat(3 * 1024 * 1024) + '\n%%EOF');
  }
  return dir;
}
function sample(pids) {
  const rows = execFileSync('ps', ['-p', pids.join(','), '-o', 'pid=,rss=,time='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  })
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/));
  if (rows.length !== pids.length) throw Error('A sampled process exited');
  return {
    at: performance.now(),
    rssByPID: Object.fromEntries(rows.map(([pid, rss]) => [pid, Number(rss) / 1024])),
    rssMiB: rows.reduce((sum, [, rss]) => sum + Number(rss) / 1024, 0),
    cpu: rows.reduce((sum, [, , cpu]) => sum + cpu.split(':').reduce((s, v) => s * 60 + Number(v), 0), 0),
  };
}
async function run(dir, index, variant) {
  const home = join(root, 'profile-' + basename(dir) + '-' + variant + '-' + index);
  const cfg = join(home, 'Library/Application Support/com.ttjl.work');
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'projects.json'), JSON.stringify({ paths: [dir], current: dir }));
  const env = {
    HOME: home,
    CFFIXED_USER_HOME: home,
    CODEX_HOME: join(home, '.codex'),
    XDG_CONFIG_HOME: join(home, '.config'),
    TMPDIR: home,
    USER: process.env.USER,
    LANG: 'en_US.UTF-8',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    WORK_PROBE_PROJECT: dir,
    WORK_PROBE_PREVIEW: preview ? '1' : '',
    WORK_PROBE_IDLE: idle + 's',
  };
  const arch = process.arch === 'x64' ? 'amd64' : process.arch;
  const exe = join(copy, 'build/perf-' + variant, 'darwin-' + arch, 'Work.app/Contents/MacOS/Work');
  const start = Date.now();
  const child = spawn(exe, [], {
    cwd: dir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 45000 + idle * 1000,
    killSignal: 'SIGKILL',
  });
  const rows = [],
    metrics = [],
    stages = [];
  let stderr = '',
    timer,
    error,
    hidden = false;
  child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-2048)));
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('WORK_STAGE ')) stages.push([line.split(' ')[1], Number(line.split(' ')[2]) - start]);
    if (line === 'WORK_HIDDEN') hidden = true;
    if (!line.startsWith('WORK_SAMPLE ')) return;
    const row = JSON.parse(line.slice('WORK_SAMPLE '.length));
    rows.push(row);
    if (row.n !== 2 || !idle) return;
    const pids = [...new Set([row.pid, row.web, row.gpu].filter(Boolean))];
    if (!row.web) error = Error('The web process could not be identified');
    let last;
    timer = setInterval(() => {
      try {
        const curr = sample(pids);
        if (last && last.hidden === hidden)
          metrics.push({
            hidden,
            rssMiB: curr.rssMiB,
            rssByPID: curr.rssByPID,
            cpuPercent: ((curr.cpu - last.cpu) * 100000) / (curr.at - last.at),
          });
        last = { ...curr, hidden };
      } catch (e) {
        error = e;
        clearInterval(timer);
      }
    }, 1000);
  });
  const [code, signal] = await once(child, 'close');
  clearInterval(timer);
  if (error) throw error;
  if (
    code !== 0 ||
    rows.length !== (preview ? 3 : 2) ||
    rows.some((r) => r.page.error) ||
    (preview && rows[2]?.page.tested?.length !== 6)
  )
    throw Error(JSON.stringify({ code, signal, rows, stages, stderr }));
  return { freshMs: rows[0].at - start, reloadMs: rows[1].at - rows[1].reload, rows, stages, metrics };
}
try {
  prepare();
  for (const files of scenarios) {
    const dir = project(files);
    const measurements = new Map(variants.map((variant) => [variant, { raw: [], failures: [] }]));
    for (let i = 0; i < count; i++) {
      // Rotate order to distribute cache and temperature effects across variants.
      const order = variants.map((_, offset) => variants[(i + offset) % variants.length]);
      for (const variant of order) {
        const { raw, failures } = measurements.get(variant);
        if (i || variant !== order[0]) await delay(1250);
        while (raw.length <= i) {
          try {
            const result = await run(dir, i + failures.length, variant);
            raw.push(result);
            console.log('Native', variant, files, i + 1, 'fresh', result.freshMs, 'reload', result.reloadMs, 'ms');
          } catch (error) {
            failures.push(error.message);
            console.warn('Incomplete native sample', variant, error.message);
            if (failures.length > Math.ceil(count / 5)) {
              results.push({ variant, files, raw, failures });
              throw error;
            }
            await delay(2000);
          }
        }
      }
    }
    for (const variant of variants) {
      const { raw, failures } = measurements.get(variant);
      const row = {
        variant,
        files,
        failures,
        freshProcess: stats(raw.map((r) => r.freshMs)),
        reload: stats(raw.map((r) => r.reloadMs)),
        idle: [],
      };
      for (const hidden of [false, true]) {
        const metrics = raw.flatMap((r) => r.metrics.filter((m) => m.hidden === hidden));
        if (metrics.length)
          row.idle.push({
            hidden,
            rssMiB: stats(metrics.map((m) => m.rssMiB)),
            cpuPercent: stats(metrics.map((m) => m.cpuPercent)),
            meanCPU: metrics.reduce((sum, m) => sum + m.cpuPercent, 0) / metrics.length,
          });
      }
      console.log(JSON.stringify(row));
      results.push({ ...row, raw });
      if (failures.length) process.exitCode = 1;
    }
    const baseline = results.find((r) => r.files === files && r.variant === 'baseline');
    if (baseline)
      for (const row of results.filter((r) => r.files === files && r.variant !== 'baseline')) {
        row.comparison = Object.fromEntries(
          ['p50', 'p95'].map((percentile) => {
            const before = baseline.freshProcess[percentile];
            const increaseMs = row.freshProcess[percentile] - before;
            return [
              percentile,
              { increaseMs, allowedMs: Math.max(before * 0.05, 10), pass: increaseMs <= Math.max(before * 0.05, 10) },
            ];
          }),
        );
        console.log('Comparison', row.variant, files, JSON.stringify(row.comparison));
        if (process.argv.includes('--enforce') && Object.values(row.comparison).some((r) => !r.pass)) process.exitCode = 1;
      }
  }
} finally {
  report(
    name,
    'macOS production build, non-activating window, new process/profile and same WebView reload, system caches retained (ms)',
    results,
    source,
  );
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
