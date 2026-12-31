import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { digest } from '../perf/artifacts.mjs';
import { treeDigest } from '../perf/fingerprint.mjs';
import { report } from '../perf/report.mjs';

// Run with native Node and Go in each Windows 10/11 environment. A cross-build
// or x64 emulation on ARM must not count as an ARM64 acceptance run.
assert.equal(process.platform, 'win32', 'Run pnpm test:windows on Windows 10/11');
assert.ok(Number(release().split('.')[2]) >= 17763, 'Windows 10 1809+ or Windows 11 required');
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();
const powershell = (script) =>
  read('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'\n" + script]);
// Environment variables can describe the emulated x64 process on ARM64.
// Get the processor architecture and client/server distinction from Windows.
const cpu = powershell(
  "if ((Get-CimInstance Win32_OperatingSystem).ProductType -ne 1) { throw 'Windows client required' }\n" +
    '(Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture',
);
const host = { 9: 'amd64', 12: 'arm64' }[cpu];
assert.ok(host, 'Unsupported Windows processor architecture: ' + cpu);
assert.equal(process.arch, host === 'amd64' ? 'x64' : 'arm64', 'Use native Node.js');
assert.deepEqual(read('go', ['env', 'GOOS', 'GOARCH', 'GOHOSTARCH']).split(/\s+/), ['windows', host, host], 'Use native Go');
const webview = powershell(String.raw`
$key = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
foreach ($base in 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\Software') {
  $v = (Get-ItemProperty -LiteralPath (Join-Path $base $key) -ErrorAction SilentlyContinue).pv
  if ($v -and $v -ne '0.0.0.0') { $v; break }
}
`);
const go = read('go', ['version']);
const git = read('git', ['--version']);
console.log('Windows', release(), host, go, git, 'WebView2', webview || 'not detected');
const env = { ...process.env, CGO_ENABLED: '0' };
const suites = [
  [
    'internal/backend',
    [
      'WindowsConPTY',
      'WindowsListenerRows',
      'WindowsDirectoryReport',
      'WorkspaceStableID',
      'WorktreeIdentityCapturedBeforeReplacement',
      'WindowsWorkspacePaths',
      'WindowsLockedFileSave',
      'WindowsJobWorkspaceIdentity',
      'WindowsPortOwnership',
      'WindowsProcessSampling',
      'WindowsWorkerCancellation',
      'WindowsTurnOwnership',
      'WindowsShellArguments',
      'WindowsAgentCommandLocations',
      'WindowsNodeCommandSearchPaths',
    ],
  ],
  [
    'tests/go',
    [
      'ResourceAttribution',
      'ResourceLifecycle',
      'TerminalPortAddresses',
      'TerminalOwnedListener',
      'TerminalSplitInheritsOnlyItsOwnWorkspaceCwd',
      'TerminalExplorerInitialDirectory',
      'WorkspaceBranches',
      'WorkspaceDirectoryAndCopy',
      'WriteFileSafeAtomicText',
      'EditorDocumentFormatsAndIdentity',
    ],
  ],
  ['internal/frontend', ['ArchiveReplacement']],
  ['internal/orchestration', ['IPCRequestAtDecoderBoundary', 'IPCDisconnectCancelsHandler']],
];
const verified = [];
for (const [pkg, names] of suites) {
  const tests = names.map((name) => 'Test' + name);
  const result = spawnSync('go', ['test', '-json', '-count=1', '-timeout=3m', '-run=^(' + tests.join('|') + ')$', './' + pkg], {
    env,
    encoding: 'utf8',
    maxBuffer: 8 << 20,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  const passed = new Set();
  for (const line of result.stdout.trim().split(/\r?\n/).filter(Boolean)) {
    const event = JSON.parse(line);
    if (event.Output) process.stdout.write(event.Output);
    assert.notEqual(event.Action, 'skip', 'Skipped test: ' + event.Test);
    if (event.Action === 'pass') passed.add(event.Test);
  }
  if (result.stderr) process.stderr.write(result.stderr);
  assert.equal(result.status, 0, pkg + ' failed');
  for (const test of tests) assert.ok(passed.has(test), 'Missing or skipped test: ' + test);
  verified.push(...tests.map((test) => pkg + '/' + test));
}

const installer = process.argv.includes('--installer') ? await verifyInstallation() : null;
report('windows-' + host + (installer ? '-installer' : '-native'), 'Windows 11 native', {
  host,
  go,
  git,
  webview: webview || null,
  verified,
  installer,
});

// NSIS updates HKCU and creates a shortcut. Only opt in on a disposable
// Windows profile. Never upgrade or remove an existing user installation.
async function verifyInstallation() {
  execFileSync(process.execPath, ['scripts/check/check-windows.mjs'], { stdio: 'inherit' });
  const registry = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\com.ttjl.work';
  const occupied = () =>
    powershell(
      "[bool]((Test-Path '" +
        registry +
        "') -or (Get-Process -Name Work -ErrorAction SilentlyContinue) -or " +
        "(Test-Path (Join-Path ([Environment]::GetFolderPath('Programs')) 'Work.lnk')) -or " +
        "(Test-Path (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Work.lnk')))",
    ) !== 'False';
  assert.ok(!occupied(), 'Installer tests require a clean, disposable Windows account without Work');
  const target = resolve('build', 'windows-' + host);
  const setup = join(
    target,
    readdirSync(target).find((file) => /^work-setup-.*\.exe$/i.test(file)),
  );
  const parent = mkdtempSync(join(tmpdir(), 'work-setup-'));
  const dir = join(parent, 'Work 安装测试');
  const uninstall = join(dir, 'Uninstall.exe');
  const owned = () =>
    powershell(
      "[bool]((Test-Path '" +
        registry +
        "') -and ((Get-ItemPropertyValue '" +
        registry +
        "' InstallLocation).TrimEnd('\\') -eq '" +
        dir.replaceAll("'", "''") +
        "'))",
    ) === 'True';
  try {
    for (const operation of ['install', 'reinstall']) {
      // NSIS /D must be last and unquoted, even when it contains spaces.
      execFileSync(setup, ['/S', '/D=' + dir], { argv0: '"' + setup + '"', timeout: 120000, windowsVerbatimArguments: true });
      assert.ok(owned(), operation + ' registered the wrong location');
      assert.ok(existsSync(uninstall), operation + ' did not create the uninstaller');
      assert.equal(powershell("Test-Path (Join-Path ([Environment]::GetFolderPath('Programs')) 'Work.lnk')"), 'True');
      assert.equal(treeDigest(join(dir, 'licenses')), treeDigest(join(target, 'licenses')), operation + ' licenses');
      for (const file of ['Work.exe', 'bin/work.exe', 'Sqlitecore.dll', 'frontend.zip']) {
        assert.equal(digest(join(dir, file)), digest(join(target, file)), operation + ' mismatch: ' + file);
      }
      assert.match(read(join(dir, 'bin/work.exe'), ['orchestration', '--help']), /orchestration/i);
      console.log(operation, 'verified', host);
    }
  } finally {
    if (existsSync(uninstall) && owned()) {
      execFileSync(uninstall, ['/S'], { timeout: 60000 });
      // The NSIS uninstaller finishes from a temporary copy.
      for (let i = 0; i < 150 && existsSync(dir); i++) await delay(200);
      assert.ok(!existsSync(dir) && !occupied(), 'Uninstall did not clean the test installation');
      console.log('uninstall verified', host);
    }
    if (readdirSync(parent).length === 0) rmdirSync(parent);
  }
  assert.ok(!existsSync(dir) && !occupied(), 'Test installation was not removed');
  return { name: basename(setup), sha256: digest(setup), verified: ['install', 'reinstall', 'uninstall'] };
}
