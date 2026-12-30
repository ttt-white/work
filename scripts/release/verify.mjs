import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditDesktopArchive, reportPackageSizes } from './audit-desktop.mjs';
import { assets, platforms, releases, stable, updates, version } from './catalog.mjs';
import { compareVersions, releaseSection } from './changelog.mjs';
import { auditHostArchive } from './audit-host.mjs';
import { verifyHostManifest } from './host-manifest.mjs';

const key = createPublicKey({
  key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(updates.publicKey, 'base64').toString('base64url') },
  format: 'jwk',
});
export const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
export const releaseDir = join('build', 'releases', 'v' + version);

export function verifyRelease(dir = releaseDir) {
  const files = assets();
  const expected = new Set([
    ...Object.values(files.desktop),
    ...Object.values(files.cli),
    files.plugin,
    files.relay,
    files.sums,
    ...(platforms.some((p) => p.os === 'linux') ? ['install.sh'] : []),
    'install.ps1',
    files.host,
    files.hostInstaller,
    files.hostManifest,
  ]);
  const entry = releaseSection(readFileSync(updates.changelog, 'utf8'), version);
  assert(entry?.notes, 'Missing changelog section');
  const path = (name) => join(dir, name);
  for (const { target, os, arch } of platforms) {
    const manifest = 'update-' + target + '.json';
    expected.add(manifest);
    const data = JSON.parse(readFileSync(path(manifest), 'utf8'));
    assert.equal(data.version, version, manifest);
    assert.equal(data.notes, entry.notes, manifest + ' notes');
    if (os === 'linux') {
      expected.add('work_' + version + '_' + arch + '.deb');
      expected.add('work-' + version + '-1.' + (arch === 'amd64' ? 'x86_64' : 'aarch64') + '.rpm');
    }
    const check = (record, kind, from, name) => {
      assert.equal(record.url, releases + '/download/v' + version + '/' + name, manifest + ' URL');
      const file = path(name);
      assert.equal(statSync(file).size, record.size, name);
      const sha = digest(file);
      // Match the signed file statement used by the pinned MyGo runtime. It
      // binds the archive to this app, platform and source/target versions.
      const statement = [
        'mygo-update-file-2',
        'app com.ttjl.work',
        'kind ' + kind,
        'target ' + target,
        'version ' + version,
        'from ' + from,
        'sha256 ' + sha,
        '',
      ].join('\n');
      assert(verify(null, Buffer.from(sha, 'hex'), key, Buffer.from(record.signature, 'base64')), name + ' signature');
      assert(verify(null, Buffer.from(statement), key, Buffer.from(record.signature2, 'base64')), name + ' signature2');
      expected.add(name);
    };
    const archive = 'work-' + version + '-' + target + '.tar.gz';
    check(data, 'archive', '', archive);
    auditDesktopArchive(path(archive), target);
    for (const delta of data.deltas ?? []) {
      assert(stable.test(delta.from) && compareVersions(delta.from, version) < 0, manifest + ' delta');
      check(delta, 'delta', delta.from, 'work-' + delta.from + '-to-' + version + '-' + target + '.delta');
    }
    const entries = execFileSync('unzip', ['-Z1', path(files.cli[target])], { encoding: 'utf8' })
      .trim()
      .split('\n');
    assert(entries.includes(os === 'windows' ? 'work.exe' : 'work'), target + ' CLI');
  }
  const all = readdirSync(dir).sort();
  auditHostArchive(path(files.host));
  verifyHostManifest(dir);
  assert.deepEqual(all, [...expected].sort(), 'Release file list does not match expected packages');
  const lines = all
    .filter((name) => name !== files.sums)
    .map((name) => {
      assert(statSync(path(name)).size > 0, name + ' is empty');
      if (name.endsWith('.zip')) execFileSync('unzip', ['-tq', path(name)]);
      return digest(path(name)) + '  ' + name;
    });
  assert.equal(readFileSync(path(files.sums), 'utf8'), lines.join('\n') + '\n', 'SHA256SUMS');
  const packages = all.filter((name) => /\.(zip|dmg|tar\.gz|rpm|deb|exe|delta)$/.test(name));
  console.table(reportPackageSizes(packages.map(path)));
  console.log(
    'Work ' + version + ' · ' + all.length + ' 个发布文件，' + platforms.length + ' 份签名更新清单及 Windows 主机包，校验通过',
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) verifyRelease(process.argv[2]);
