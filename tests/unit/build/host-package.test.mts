import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { auditHostArchive, hostFiles } from '../../../scripts/release/audit-host.mjs';
import { assets, updates, version } from '../../../scripts/release/catalog.mjs';
import { hostStatement } from '../../../scripts/release/host-manifest.mjs';

function pe(subsystem: number, dll = false) {
  const bytes = Buffer.alloc(256);
  bytes.write('MZ');
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(subsystem, 64 + 24 + 68);
  if (dll) bytes.writeUInt16LE(0x2000, 64 + 22);
  return bytes;
}
test('主机 ZIP 独立白名单检查架构、无控制台后台和必要 DLL，拒绝夹带与符号链接', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'work-host-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage');
  mkdirSync(join(stage, 'licenses'), { recursive: true });
  for (const name of hostFiles)
    writeFileSync(
      join(stage, name),
      name.endsWith('.exe') ? pe(name === 'work-host.exe' ? 2 : 3) : name.endsWith('.dll') ? pe(2, true) : 'notice',
    );
  let count = 0;
  const zip = (files = hostFiles) => {
    const file = join(root, ++count + '.zip');
    execFileSync('zip', ['-q', '-y', file, ...files], { cwd: stage });
    return file;
  };
  assert.equal(auditHostArchive(zip()).length, hostFiles.length);
  writeFileSync(join(stage, 'source.go'), 'package main');
  assert.throws(() => auditHostArchive(zip([...hostFiles, 'source.go'])), /reviewed files/);
  assert.throws(() => auditHostArchive(zip(hostFiles.filter((name) => !name.endsWith('.dll')))), /reviewed files/);
  writeFileSync(join(stage, 'work-host.exe'), pe(3));
  assert.throws(() => auditHostArchive(zip()), /subsystem/);
  const wrong = pe(2);
  wrong.writeUInt16LE(0xaa64, 68);
  writeFileSync(join(stage, 'work-host.exe'), wrong);
  assert.throws(() => auditHostArchive(zip()), /x64/);
  rmSync(join(stage, 'work-host.exe'));
  symlinkSync('/etc/hosts', join(stage, 'work-host.exe'));
  assert.throws(() => auditHostArchive(zip()), /regular files/);
});
test('主机签名格式、公钥与 Go 安装命令校验一致，脚本不允许额外资产', () => {
  const go = readFileSync('internal/backend/host_setup.go', 'utf8');
  assert(go.includes(updates.publicKey));
  assert(go.includes('work-host-package-1'));
  const files = assets();
  assert.equal(files.host, 'work-host-' + version + '-windows-amd64.zip');
  const installer = readFileSync('scripts/host/install.ps1', 'utf8');
  for (const file of hostFiles) assert(installer.includes("'" + file + "'"), file);
  assert(installer.includes('Get-FileHash'));
  assert(installer.includes('host setup --config'));
  assert(!installer.includes('RunAs'));
  assert(!installer.includes('ExecutionPolicy Bypass'));
  assert.equal(
    hostStatement({
      version: '1.2.3',
      target: 'windows-amd64',
      url: 'u',
      sha256: 'a',
      size: 1,
      installerUrl: 'i',
      installerSha256: 'b',
    }),
    'work-host-package-1\nversion 1.2.3\ntarget windows-amd64\nurl u\nsha256 a\nsize 1\ninstaller i\ninstaller-sha256 b\n',
  );
});
