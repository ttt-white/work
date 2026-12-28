import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// codesign selects an identity by certificate SHA-1. The self-signed leaf is
// also the root. Its default designated requirement survives code changes.
const identity = '284E8C0B6B22D490F9640FDC5A6A0E649700AC12';
const requirement = 'identifier "com.ttjl.work" and certificate leaf = H"' + identity + '"';
const codesign = (args) => execFileSync('/usr/bin/codesign', args, { stdio: 'inherit' });

export function hasMacIdentity(keychain) {
  // -v hides self-signed identities unless explicitly trusted on this Mac.
  const args = ['find-identity', '-p', 'codesigning'];
  if (keychain) args.push(keychain);
  return execFileSync('/usr/bin/security', args, { encoding: 'utf8' }).includes(identity);
}

export function verifyMacApp(app) {
  codesign(['--verify', '--deep', '--strict', '-R=' + requirement, app]);
}

// Check what the updater will install, including the code signature resources
// that must survive archiving and extraction.
export function verifyMacUpdate(archive) {
  const dir = mkdtempSync(join(tmpdir(), 'work-update-'));
  try {
    execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', dir, 'Work.app']);
    verifyMacApp(join(dir, 'Work.app'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function signMacApp(app, keychain) {
  // MyGo's standard production path enables Developer ID timestamping and
  // library validation. A self-signed app has no Apple Team ID for its dylibs.
  const args = ['--force', '--sign', identity, '--timestamp=none'];
  if (keychain) args.push('--keychain', keychain);
  const contents = join(app, 'Contents');
  for (const path of ['Frameworks/libDictation.dylib', 'Resources/libSqlitecore.dylib', 'Resources/bin/work']) {
    codesign([...args, '--preserve-metadata=entitlements', join(contents, path)]);
  }
  codesign([...args, app]);
  verifyMacApp(app);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  signMacApp(process.argv[2], process.env.WORK_MACOS_KEYCHAIN);
}
