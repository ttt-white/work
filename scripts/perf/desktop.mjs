import { desktopGoEnv } from '../build/desktop-go.mjs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { option, report, samples, stats } from './report.mjs';

// PIDs are explicit because WKWebView's auxiliary processes may belong to
// launchd. Never combine a different app's WebViews with the selected app.
const pids = option('pids', '').split(',').filter(Boolean).map(Number);
if (pids.some((p) => !Number.isSafeInteger(p) || p < 1)) throw new Error('Invalid --pids');
const count = samples(30);
const results = { pids };
function sample() {
  const windows = process.platform === 'win32';
  const data = windows
    ? execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          'Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -in ' +
            pids.join(',') +
            ' } | ForEach-Object { "$($_.IDProcess) $($_.WorkingSet) $($_.PercentProcessorTime)" }',
        ],
        { encoding: 'utf8' },
      )
    : execFileSync('ps', ['-p', pids.join(','), '-o', 'pid=,rss=,%cpu='], {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
      });
  const rows = data
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).map(Number));
  if (pids.some((pid) => !rows.some((row) => row[0] === pid))) throw new Error('A selected app process exited');
  return {
    rssMiB: rows.reduce((s, r) => s + r[1], 0) / (windows ? 1048576 : 1024),
    cpuPercent: rows.reduce((s, r) => s + r[2], 0),
  };
}
if (pids.length) {
  const measurements = [];
  for (let i = 0; i < count; i++) {
    if (i) await delay(1000);
    measurements.push(sample());
  }
  results.processes = {
    rssMiB: stats(measurements.map((r) => r.rssMiB)),
    cpuPercent: stats(measurements.map((r) => r.cpuPercent)),
    measurements,
  };
  console.log(results.processes.rssMiB, results.processes.cpuPercent);
} else console.log('Process sampling skipped. Pass --pids=APP_PID,WEBVIEW_PID,... to measure the selected processes.');
const env = desktopGoEnv();
results.compiler = env.WORK_GO_DEFAULTS === '1' ? 'Go defaults' : 'desktop build';
const output = execFileSync(
  'go',
  [
    'test',
    './internal/backend',
    '-run=^$',
    '-bench=Benchmark(Terminal|SessionHistory|Workspace)',
    '-benchtime=300ms',
    '-benchmem',
    '-count=5',
  ],
  { encoding: 'utf8', env },
);
console.log(output);
results.benchmarks = {};
for (const [, name, ns, bytes, allocs] of output.matchAll(
  /^(Benchmark\S+)\s+\d+\s+([.\d]+) ns\/op.*?([0-9]+) B\/op\s+([0-9]+) allocs\/op/gm,
)) {
  (results.benchmarks[name] ??= []).push({ ns: Number(ns), bytes: Number(bytes), allocs: Number(allocs) });
}
for (const [key, raw] of Object.entries(results.benchmarks))
  results.benchmarks[key] = {
    ns: stats(raw.map((r) => r.ns)),
    bytes: stats(raw.map((r) => r.bytes)),
    allocs: stats(raw.map((r) => r.allocs)),
    raw,
  };
report('desktop', 'Go benchmarks and optional process samples', results);
