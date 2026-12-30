import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assets, releases, updates, version } from './catalog.mjs';

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
export function hostStatement(m) {
  return [
    'work-host-package-1',
    'version ' + m.version,
    'target ' + m.target,
    'url ' + m.url,
    'sha256 ' + m.sha256,
    'size ' + m.size,
    'installer ' + m.installerUrl,
    'installer-sha256 ' + m.installerSha256,
    '',
  ].join('\n');
}
export function hostManifest(dir) {
  const files = assets();
  const base = releases + '/download/v' + version + '/';
  return {
    version,
    target: 'windows-amd64',
    url: base + files.host,
    sha256: digest(join(dir, files.host)),
    size: statSync(join(dir, files.host)).size,
    installerUrl: base + files.hostInstaller,
    installerSha256: digest(join(dir, files.hostInstaller)),
  };
}
export function signHostManifest(dir, text) {
  const raw = Buffer.from(text.trim(), 'base64');
  assert.equal(raw.length, 64, 'Invalid update signing key');
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(updates.publicKey, 'base64').toString('base64url') },
    format: 'jwk',
  });
  const manifest = hostManifest(dir);
  manifest.signature = sign(null, Buffer.from(hostStatement(manifest)), key).toString('base64');
  assert(
    verify(null, Buffer.from(hostStatement(manifest)), publicKey, Buffer.from(manifest.signature, 'base64')),
    'Host key must match embedded update key',
  );
  writeFileSync(join(dir, assets().hostManifest), JSON.stringify(manifest, null, 2) + '\n');
}
export function verifyHostManifest(dir) {
  const actual = JSON.parse(readFileSync(join(dir, assets().hostManifest), 'utf8'));
  const { signature, ...content } = actual;
  assert.deepEqual(content, hostManifest(dir), 'Host manifest differs from package/installer');
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(updates.publicKey, 'base64').toString('base64url') },
    format: 'jwk',
  });
  assert(verify(null, Buffer.from(hostStatement(content)), key, Buffer.from(signature, 'base64')), 'Host package signature');
}
