import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { signMacApp, verifyMacApp, verifyMacUpdate } from '../../../scripts/release/macos-sign.mjs';

test('macOS 无需证书即可签署安装包和更新归档，拒绝错误标识及资源篡改', { skip: process.platform !== 'darwin' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'work-signing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'Work.app');
  const contents = join(app, 'Contents');
  for (const path of ['MacOS', 'Frameworks', 'Resources/bin']) mkdirSync(join(contents, path), { recursive: true });
  const dylib = join(dir, 'fixture.dylib');
  execFileSync('xcrun', ['clang', '-dynamiclib', '-x', 'c', '-', '-o', dylib], { input: 'int fixture(void) { return 1; }' });
  for (const path of ['Frameworks/libDictation.dylib', 'Frameworks/libNativeview.dylib', 'Resources/libSqlitecore.dylib']) {
    copyFileSync(dylib, join(contents, path));
  }
  const binary = join(contents, 'MacOS/Work');
  execFileSync('xcrun', ['clang', '-x', 'c', '-', '-o', binary], { input: 'int main(void) { return 0; }' });
  copyFileSync(binary, join(contents, 'Resources/bin/work'));
  writeFileSync(
    join(contents, 'Info.plist'),
    '<?xml version="1.0"?><plist version="1.0"><dict>' +
      '<key>CFBundleExecutable</key><string>Work</string><key>CFBundleIdentifier</key><string>com.ttjl.work</string>' +
      '<key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  const resource = join(contents, 'Resources/settings.json');
  writeFileSync(resource, '{}');
  signMacApp(app);
  const details = spawnSync('/usr/bin/codesign', ['-d', '--verbose=4', app], { encoding: 'utf8' });
  assert.equal(details.status, 0);
  assert.match(details.stderr, /^Signature=adhoc$/m);
  assert.equal(spawnSync(binary).status, 0);
  assert.equal(spawnSync(join(contents, 'Resources/bin/work')).status, 0);
  const archive = join(dir, 'update.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', dir, 'Work.app']);
  verifyMacUpdate(archive);

  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'com.example.other', app]);
  assert.throws(() => verifyMacApp(app));
  signMacApp(app);
  writeFileSync(resource, '{"changed":true}');
  assert.throws(() => verifyMacApp(app));
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', dir, 'Work.app']);
  assert.throws(() => verifyMacUpdate(archive));
});
