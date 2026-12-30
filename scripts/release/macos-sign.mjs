import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// securityd assigns self-signed code a cdhash partition even when its
// designated requirement is stable. Only Apple-issued signing identities
// receive a stable teamid partition, which the login Keychain needs on update.
export const macTeam = '88VHLXZ7KV';
const developerID =
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
const development =
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.1] exists and certificate leaf[field.1.2.840.113635.100.6.1.12] exists';
const team = 'certificate leaf[subject.OU] = "' + macTeam + '"';
const requirement = 'identifier "com.ttjl.work" and ' + team + ' and ((' + developerID + ') or (' + development + '))';
const codesign = (args) => execFileSync('/usr/bin/codesign', args, { stdio: 'inherit' });

export function macIdentity(keychain, { distribution = false } = {}) {
  const read = (args) => execFileSync('/usr/bin/security', [...args, ...(keychain ? [keychain] : [])], { encoding: 'utf8' });
  const identities = [
    ...read(['find-identity', '-v', '-p', 'codesigning']).matchAll(/^\s*\d+\) ([A-F0-9]{40}) "([^"\r\n]+)"/gim),
  ];
  if (!identities.length) return;
  const certificates = (
    read(['find-certificate', '-a', '-p']).match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
  ).map((pem) => new X509Certificate(pem));
  for (const prefix of ['Developer ID Application:', ...(distribution ? [] : ['Apple Development:', 'Mac Developer:'])]) {
    for (const [, hash, name] of identities) {
      if (!name.startsWith(prefix)) continue;
      const certificate = certificates.find((cert) => cert.fingerprint.replaceAll(':', '') === hash.toUpperCase());
      // A certificate's display name is not its team. Unified Apple Development
      // certificates can have a different ID in the name's final parentheses.
      if (certificate?.subject.split('\n').includes('OU=' + macTeam)) return hash;
    }
  }
}

export function hasMacIdentity(keychain, options) {
  return Boolean(macIdentity(keychain, options));
}

export function verifyMacApp(app, { distribution = false } = {}) {
  const expected = distribution ? requirement + ' and (' + developerID + ')' : requirement;
  codesign(['--verify', '--deep', '--strict', '-R=' + expected, app]);
  const designated = execFileSync('/usr/bin/codesign', ['-d', '-r-', app], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const canonical = execFileSync('/usr/bin/csreq', ['-r', '=' + requirement, '-t'], { encoding: 'utf8' }).trim();
  if (designated.trim() !== 'designated => ' + canonical) {
    throw Error('Work 的 designated requirement 必须固定为 Apple 签发的团队身份，不能绑定版本指纹。');
  }
}

// Check what the updater will install, including the code signature resources
// that must survive archiving and extraction.
export function verifyMacUpdate(archive, options) {
  const dir = mkdtempSync(join(tmpdir(), 'work-update-'));
  try {
    execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', dir, 'Work.app']);
    verifyMacApp(join(dir, 'Work.app'), options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function signMacApp(app, keychain, { distribution = false } = {}) {
  const identity = macIdentity(keychain, { distribution });
  if (!identity) {
    throw Error(
      '缺少团队 ' + macTeam + ' 的 ' + (distribution ? 'Developer ID Application 发布证书' : 'Apple 代码签名证书') + '及私钥。',
    );
  }
  const args = ['--force', '--sign', identity, '--timestamp=none'];
  if (keychain) args.push('--keychain', keychain);
  const contents = join(app, 'Contents');
  for (const path of ['Frameworks/libDictation.dylib', 'Resources/libSqlitecore.dylib', 'Resources/bin/work']) {
    codesign([...args, '--preserve-metadata=entitlements', join(contents, path)]);
  }
  codesign([...args, '--requirements', '=designated => ' + requirement, app]);
  verifyMacApp(app, { distribution });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  signMacApp(process.argv[2], process.env.WORK_MACOS_KEYCHAIN, { distribution: process.env.WORK_MACOS_RELEASE === '1' });
}
