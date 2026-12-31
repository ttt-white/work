import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { digest, verifyArtifact, verifyCLI, verifyTree } from '../perf/artifacts.mjs';
import { sourceDigest, treeDigest } from '../perf/fingerprint.mjs';

// The NSIS bootstrapper is x86 even when the installed payload is ARM64.
function checkPE(path, machine, subsystem) {
  const bytes = readFileSync(path);
  assert.equal(bytes.toString('ascii', 0, 2), 'MZ', path);
  const pe = bytes.readUInt32LE(0x3c);
  assert.equal(bytes.readUInt32LE(pe), 0x4550, path);
  assert.equal(bytes.readUInt16LE(pe + 4), machine, path + ' architecture');
  if (subsystem) assert.equal(bytes.readUInt16LE(pe + 24 + 68), subsystem, path + ' subsystem');
  if (path.endsWith('.dll')) assert.ok(bytes.readUInt16LE(pe + 22) & 0x2000, path + ' DLL');
}

const out = process.argv[2] ?? 'build';
const source = sourceDigest();
const frontend = digest('build/frontend.zip');
const manifest = digest('dist/.vite/manifest.json');
const licenses = treeDigest('resources/licenses');
assert.equal(verifyTree('build', 'web', 'dist', source), undefined, 'Rebuild the web frontend from this checkout');
const selected = process.argv.slice(3);
if (selected.some((arch) => !['amd64', 'arm64'].includes(arch))) throw Error('Unknown Windows architecture');
for (const [arch, machine] of [
  ['amd64', 0x8664],
  ['arm64', 0xaa64],
].filter(([arch]) => (selected.length ? selected : ['amd64']).includes(arch))) {
  const target = 'windows-' + arch;
  const dir = join(out, target);
  const installers = readdirSync(dir).filter((name) => /^work-setup-.*\.exe$/i.test(name));
  assert.equal(installers.length, 1, 'Expected one installer in ' + dir);
  const [installer] = installers;
  assert.ok(installer.endsWith('-' + arch + '.exe'), installer);
  const problem =
    verifyArtifact(out, target, frontend, manifest, installer, source) ?? verifyCLI(target, join(dir, 'bin/work.exe'), source);
  if (problem) throw new Error(target + ': ' + problem);
  assert.equal(treeDigest(join(dir, 'licenses')), licenses, target + ' licenses');
  checkPE(join(dir, 'Work.exe'), machine, 2);
  checkPE(join(dir, 'bin/work.exe'), machine, 3);
  checkPE(join(dir, 'Sqlitecore.dll'), machine);
  checkPE(join(dir, installer), 0x14c, 2);
  console.log(target, installer, 'SHA-256', digest(join(dir, installer)));
}
