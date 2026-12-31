import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { desktopGoEnv } from './desktop-go.mjs';
import { assets, version } from '../release/catalog.mjs';
import { auditHostArchive, hostFiles } from '../release/audit-host.mjs';
import { reportPackageSizes } from '../release/audit-desktop.mjs';
import { signHostManifest } from '../release/host-manifest.mjs';

const digest = (b) => createHash('sha256').update(b).digest('hex');
function licenseNotices(env) {
  const modules = execFileSync(
    'go',
    ['list', '-deps', '-f', '{{if .Module}}{{.Module.Path}}|{{.Module.Dir}}{{end}}', './cmd/work-host', './cmd/work'],
    { env, encoding: 'utf8' },
  )
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.includes('|') && !line.startsWith('ttjl/work|'));
  const texts = [
    'Work Host includes the Work backend, CLI and MyGo Sqlitecore. SQLite is in the public domain: https://www.sqlite.org/copyright.html',
  ];
  for (const line of [...new Set(modules)].sort()) {
    const [name, dir] = line.split('|');
    const files = readdirSync(dir).filter((file) => /^(LICENSE|COPYING|NOTICE)(\.[A-Za-z0-9_-]+)?$/i.test(file));
    assert(files.length, 'Missing license notice for ' + name);
    for (const file of files) texts.push(name + ' / ' + file + '\n\n' + readFileSync(join(dir, file), 'utf8'));
  }
  return texts.join('\n\n--------------------\n\n') + '\n';
}
export async function buildHost({ out = 'build/host', key } = {}) {
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, '.stage-'));
  const env = { ...desktopGoEnv(), GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' };
  delete env.MYGO_UPDATER_PRIVATE_KEY;
  try {
    // Resolve the DLL from this checkout's pinned MyGo manifest, then verify
    // the native bytes whether copied from a desktop build or downloaded.
    const module = execFileSync('go', ['list', '-m', '-f', '{{.Dir}}', 'github.com/egoist/mygo'], {
      env,
      encoding: 'utf8',
    }).trim();
    const manifest = JSON.parse(readFileSync(join(module, 'plugins/sqlite/internal/sqlitecore/mygo-plugin.json'), 'utf8'));
    const sqlite = manifest.libraries.find((lib) => lib.name === 'Sqlitecore').files['windows-amd64'];
    const existing = 'build/windows-amd64/Sqlitecore.dll';
    let dll;
    if (existsSync(existing) && digest(readFileSync(existing)) === sqlite.sha256) dll = readFileSync(existing);
    else {
      const response = await fetch(sqlite.url, { signal: AbortSignal.timeout(60_000) });
      assert(response.ok, 'Cannot download pinned SQLite native module');
      dll = Buffer.from(await response.arrayBuffer());
    }
    assert.equal(digest(dll), sqlite.sha256, 'SQLite digest mismatch');
    writeFileSync(join(stage, 'Sqlitecore.dll'), dll);
    execFileSync(
      'go',
      [
        'build',
        '-trimpath',
        '-ldflags=-s -w -H=windowsgui -X ttjl/work/internal/appinfo.BuildVersion=' + version,
        '-o',
        join(stage, 'work-host.exe'),
        './cmd/work-host',
      ],
      { env, stdio: 'inherit' },
    );
    // Retain the dependency guard and normal standalone CLI build path.
    execFileSync('node', ['scripts/build/build-cli.mjs', '--targets', 'windows-amd64'], { env, stdio: 'inherit' });
    copyFileSync('resources/windows-amd64/bin/work.exe', join(stage, 'work.exe'));
    copyFileSync('scripts/host/README.md', join(stage, 'README.md'));
    mkdirSync(join(stage, 'licenses'));
    writeFileSync(join(stage, 'licenses/THIRD-PARTY.txt'), licenseNotices(env));
    for (const name of ['orca', 'esbuild', 'rscode', 'work'])
      copyFileSync('resources/licenses/' + name + '.txt', join(stage, 'licenses', name + '.txt'));
    const files = assets();
    const archive = resolve(out, files.host);
    rmSync(archive, { force: true });
    execFileSync('zip', ['-q', '-X', archive, ...hostFiles], { cwd: stage });
    copyFileSync('scripts/host/install.ps1', join(out, files.hostInstaller));
    auditHostArchive(archive);
    console.table(reportPackageSizes([archive]));
    if (key) signHostManifest(out, key);
    else console.log('本地主机包已构建；未签名且未生成发行清单，不能作为已发布包生成安装命令。');
    return [files.host, files.hostInstaller, ...(key ? [files.hostManifest] : [])];
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.MYGO_UPDATER_PRIVATE_KEY;
  delete process.env.MYGO_UPDATER_PRIVATE_KEY;
  await buildHost({ out: process.argv[2] ?? 'build/host', key });
}
