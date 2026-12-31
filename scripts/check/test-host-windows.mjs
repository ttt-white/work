// Run on native Windows 10 1809+ or Windows 11 x64. No WebView2 or desktop Work
// is required. Login/lock/unlock and cross-network checks remain manual.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, release } from 'node:os';
import { join, resolve } from 'node:path';

assert.equal(process.platform, 'win32', 'Run this acceptance script on Windows');
assert.equal(process.arch, 'x64', 'Use native x64 Node.js');
assert(Number(release().split('.')[2]) >= 17763, 'Windows 10 1809+ / Windows 11 required');
const archive = resolve(
  process.argv[2] ??
    'build/host/work-host-' +
      JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version +
      '-windows-amd64.zip',
);
const root = mkdtempSync(join(tmpdir(), 'work-host-native-'));
const install = join(root, 'Local', 'Programs', 'WorkHost');
mkdirSync(install, { recursive: true });
const env = {
  ...process.env,
  APPDATA: join(root, 'Roaming'),
  LOCALAPPDATA: join(root, 'Local'),
  CGO_ENABLED: '0',
  WORK_HOST_TEST_ZIP: archive,
  WORK_HOST_TEST_INSTALL: install,
};
const run = (cmd, args, extra = {}) =>
  execFileSync(cmd, args, { env, encoding: 'utf8', windowsHide: true, timeout: 180_000, ...extra }).trim();
run('powershell.exe', [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:WORK_HOST_TEST_ZIP -DestinationPath $env:WORK_HOST_TEST_INSTALL",
]);
const cli = join(install, 'work.exe');
const call = (...args) => run(cli, ['host', ...args]);
let started = false;
try {
  assert.equal(
    JSON.parse(call('status', '--json')).running,
    false,
    'Stop your installed Work Host before running isolated acceptance',
  );
  let state = JSON.parse(call('start'));
  started = true;
  assert.equal(state.running, true);
  assert.equal(state.configured, false);
  state = JSON.parse(call('configure', '--enabled=false', '--mode', 'lan', '--name', 'Host 测试'));
  const identity = state.status.self.id;
  assert(identity);
  call('stop');
  state = JSON.parse(call('start'));
  assert.equal(state.status.self.id, identity, 'Restart changed host identity');
  call('stop');
  started = false;
  const result = run(
    'go',
    [
      'test',
      '-json',
      '-count=1',
      '-timeout=3m',
      '-run',
      'TestHost|TestRemoteBrowse|TestRemoteWorkspaceThroughRelay|TestWindowsConPTY|TestWindowsWorkerCancellation',
      './internal/hostcontrol',
      './internal/backend',
    ],
    { maxBuffer: 16 << 20 },
  );
  const events = result
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert(!events.some((event) => event.Action === 'skip'), 'Native acceptance cannot count skipped tests');
  for (const name of [
    'TestHostWindowsPipeAndSingleInstance',
    'TestHostProfileLazyIdentityAndRestart',
    'TestRemoteBrowseOutsideRegisteredProjects',
    'TestRemoteWorkspaceThroughRelay',
  ])
    assert(
      events.some((e) => e.Action === 'pass' && e.Test === name),
      'Missing native test: ' + name,
    );
  mkdirSync('build/host', { recursive: true });
  writeFileSync(
    'build/host/windows-native-result.json',
    JSON.stringify(
      {
        windows: release(),
        arch: process.arch,
        verifiedAt: new Date().toISOString(),
        tests: events.filter((e) => e.Action === 'pass' && e.Test).map((e) => e.Test),
        manualRemaining: [
          'standard user install and hidden secret entry',
          'Windows login autostart and policy failure',
          'close installation terminal and lock/unlock',
          'Windows 10 and 11 cross-network Mac pairing',
          'uninstall preserving profile and explicit purge',
        ],
      },
      null,
      2,
    ) + '\n',
  );
  console.log('原生无界面主机检查通过；未计入登录自启、交互安装和异地配对人工验收。');
} finally {
  if (started) call('stop');
  rmSync(root, { recursive: true, force: true });
}
