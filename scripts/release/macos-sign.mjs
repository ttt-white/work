import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const identifier = 'com.ttjl.work';
const codesign = (args) => execFileSync('/usr/bin/codesign', args, { stdio: 'inherit' });

// Ad-hoc signing seals the bundle without reading any signing identity or
// keychain. Authenticity of automatic updates is checked separately against
// the embedded updater public key and both signed update statements.
export function verifyMacApp(app) {
  codesign(['--verify', '--deep', '--strict', '-R=identifier "' + identifier + '"', app]);
  const details = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', app], { encoding: 'utf8' });
  if (details.error) throw details.error;
  if (details.status !== 0 || !/^Signature=adhoc$/m.test(details.stderr)) {
    throw Error('Work 必须使用不依赖证书和钥匙串的临时签名。');
  }
}

// Check the signature resources after archiving and extraction as well.
export function verifyMacUpdate(archive) {
  const dir = mkdtempSync(join(tmpdir(), 'work-update-'));
  try {
    execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', dir, 'Work.app']);
    verifyMacApp(join(dir, 'Work.app'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function signMacApp(app) {
  const args = ['--force', '--sign', '-', '--timestamp=none'];
  const contents = join(app, 'Contents');
  for (const path of [
    'Frameworks/libDictation.dylib',
    'Frameworks/libNativeview.dylib',
    'Resources/libSqlitecore.dylib',
    'Resources/bin/work',
  ]) {
    codesign([...args, '--preserve-metadata=entitlements', join(contents, path)]);
  }
  codesign([...args, '--identifier', identifier, app]);
  verifyMacApp(app);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) signMacApp(process.argv[2]);
