import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { reportPackageSizes } from './audit-desktop.mjs';

export const hostFiles = [
  'work-host.exe',
  'work.exe',
  'Sqlitecore.dll',
  'README.md',
  'licenses/THIRD-PARTY.txt',
  ...['orca', 'esbuild', 'rscode', 'work'].map((name) => 'licenses/' + name + '.txt'),
];
export function checkHostPE(bytes, name, subsystem) {
  assert(bytes.length >= 256 && bytes.toString('ascii', 0, 2) === 'MZ', name + ' PE');
  const pe = bytes.readUInt32LE(0x3c);
  assert(pe + 96 < bytes.length, name + ' PE header');
  assert.equal(bytes.readUInt32LE(pe), 0x4550, name);
  assert.equal(bytes.readUInt16LE(pe + 4), 0x8664, name + ' must be x64');
  if (subsystem) assert.equal(bytes.readUInt16LE(pe + 24 + 68), subsystem, name + ' subsystem');
  if (name.endsWith('.dll')) assert(bytes.readUInt16LE(pe + 22) & 0x2000, name + ' DLL');
}
export function auditHostArchive(file) {
  const entries = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split(/\r?\n/);
  assert.deepEqual(entries.toSorted(), hostFiles.toSorted(), 'Host archive must contain exactly the reviewed files');
  const details = execFileSync('unzip', ['-Z', '-l', file], { encoding: 'utf8' });
  const modes = details.split(/\r?\n/).filter((line) => /^[-ld]/.test(line));
  assert.equal(modes.length, entries.length, 'Unknown ZIP entry type');
  assert(
    modes.every((line) => line.startsWith('-')),
    'Host ZIP must contain regular files only',
  );
  execFileSync('unzip', ['-tq', file]);
  for (const name of hostFiles) {
    const bytes = execFileSync('unzip', ['-p', file, name], { maxBuffer: 100 * 1024 * 1024 });
    assert(bytes.length > 0, 'Empty host file: ' + name);
    if (name.endsWith('.exe') || name.endsWith('.dll'))
      checkHostPE(bytes, name, name === 'work-host.exe' ? 2 : name === 'work.exe' ? 3 : undefined);
  }
  return entries;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  auditHostArchive(process.argv[2]);
  console.table(reportPackageSizes([process.argv[2]]));
}
