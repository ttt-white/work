import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hasMacIdentity, signMacApp, verifyMacApp, verifyMacUpdate } from '../scripts/release/macos-sign.mjs';

// Exercise securityd's actual partition check. Equal designated requirements
// alone did not catch the repeated prompts of our old self-signed releases.
test('macOS 更新保留钥匙串授权，并拒绝无团队身份的同名程序', { skip: process.platform !== 'darwin' }, (t) => {
  const signingKeychain = process.env.WORK_MACOS_KEYCHAIN;
  const distribution = process.env.WORK_MACOS_RELEASE === '1';
  if (!hasMacIdentity(signingKeychain, { distribution })) {
    assert.equal(distribution, false, '正式构建必须使用 Work 团队的 Developer ID Application 证书运行钥匙串回归');
    t.skip('需要 Work 团队的 Apple 代码签名证书及私钥');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'work-keychain-update-'));
  const keychain = join(dir, 'test.keychain-db');
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe' });
  t.after(() => {
    if (existsSync(keychain)) {
      run('/usr/bin/security', ['delete-keychain', keychain]);
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const source = join(dir, 'fixture.swift');
  const dylib = join(dir, 'fixture.dylib');
  execFileSync('xcrun', ['clang', '-dynamiclib', '-x', 'c', '-', '-o', dylib], { input: 'int fixture(void) { return 1; }' });
  function app(version: string) {
    const bundle = join(dir, version, 'Work.app');
    const contents = join(bundle, 'Contents');
    for (const path of ['MacOS', 'Frameworks', 'Resources/bin']) mkdirSync(join(contents, path), { recursive: true });
    writeFileSync(
      join(contents, 'Info.plist'),
      '<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>' +
        '<key>CFBundleExecutable</key><string>Work</string><key>CFBundleIdentifier</key><string>com.ttjl.work</string>' +
        '<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>' +
        version +
        '</string></dict></plist>',
    );
    writeFileSync(
      source,
      String.raw`
import Foundation
import Security

SecKeychainSetUserInteractionAllowed(false)
let version = "${version}"
let path = CommandLine.arguments[1]
let operation = CommandLine.arguments[2]
let service = "work.keychain.update.test"
let account = "fixture"
let expected = Array("temporary regression fixture".utf8)
func check(_ status: OSStatus) {
  if status != errSecSuccess {
    print("OSStatus=\(status)")
    exit(1)
  }
}
var keychain: SecKeychain?
if operation == "create" {
  var searchList: CFArray?
  check(SecKeychainCopySearchList(&searchList))
  let password = Array(UUID().uuidString.utf8)
  let status = SecKeychainCreate(path, UInt32(password.count), password, false, nil, &keychain)
  // Restore the search list even if creation fails; tests only use this
  // explicit keychain and never read or update the login keychain.
  check(SecKeychainSetSearchList(searchList!))
  check(status)
  check(SecKeychainAddGenericPassword(keychain, UInt32(service.utf8.count), service, UInt32(account.utf8.count), account, UInt32(expected.count), expected, nil))
} else {
  check(SecKeychainOpen(path, &keychain))
  var count: UInt32 = 0
  var bytes: UnsafeMutableRawPointer?
  check(SecKeychainFindGenericPassword(keychain, UInt32(service.utf8.count), service, UInt32(account.utf8.count), account, &count, &bytes, nil))
  defer { SecKeychainItemFreeContent(nil, bytes) }
  guard let bytes, Array(UnsafeRawBufferPointer(start: bytes, count: Int(count))) == expected else { exit(2) }
}
print("\(version):ok")
`,
    );
    const binary = join(contents, 'MacOS/Work');
    run('xcrun', ['swiftc', '-suppress-warnings', source, '-o', binary]);
    copyFileSync(binary, join(contents, 'Resources/bin/work'));
    for (const path of ['Frameworks/libDictation.dylib', 'Resources/libSqlitecore.dylib'])
      copyFileSync(dylib, join(contents, path));
    return { bundle, binary };
  }
  const first = app('1');
  const next = app('2');
  signMacApp(first.bundle, signingKeychain, { distribution });
  signMacApp(next.bundle, signingKeychain, { distribution });
  assert.notDeepEqual(readFileSync(first.binary), readFileSync(next.binary));
  const requirement = (bundle: string) => run('/usr/bin/codesign', ['-d', '-r-', bundle]);
  assert.equal(requirement(first.bundle), requirement(next.bundle));
  assert.match(run(first.binary, [keychain, 'create']), /1:ok/);
  assert.match(run(next.binary, [keychain, 'read']), /2:ok/);
  assert.match(run(next.binary, [keychain, 'read']), /2:ok/);

  const archive = join(dir, 'update.tar.gz');
  run('/usr/bin/tar', ['-czf', archive, '-C', join(dir, '2'), 'Work.app']);
  verifyMacUpdate(archive, { distribution });

  // An executable with the same identifier but no Apple team must still
  // fail without a password dialog. Do not relax the Keychain item's ACL.
  const foreign = app('3');
  run('/usr/bin/codesign', ['--force', '--sign', '-', foreign.bundle]);
  const rejected = spawnSync(foreign.binary, [keychain, 'read'], { encoding: 'utf8' });
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stdout, /OSStatus=-(25308|25293)/);
  assert.throws(() => verifyMacApp(foreign.bundle));
});
