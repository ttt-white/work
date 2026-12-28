import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasMacIdentity } from './macos-sign.mjs';

// Remove signing material from the environment before starting any tools.
// Local releases can use the existing identity in the login keychain.
export function takeMacCredentials(env) {
  const p12 = env.WORK_MACOS_CERTIFICATE_P12;
  const password = env.WORK_MACOS_CERTIFICATE_PASSWORD;
  delete env.WORK_MACOS_CERTIFICATE_P12;
  delete env.WORK_MACOS_CERTIFICATE_PASSWORD;
  if (!p12 && !password && env.GITHUB_ACTIONS !== 'true') return;
  if (!p12 || !password) throw Error('发布需要同时配置 WORK_MACOS_CERTIFICATE_P12 和 WORK_MACOS_CERTIFICATE_PASSWORD。');
  // The generated password is hex. Never interpolate arbitrary text into security -i.
  if (!/^[a-f0-9]{64}$/.test(password) || Buffer.from(p12, 'base64').toString('base64') !== p12) {
    throw Error('macOS 签名证书或密码格式无效。');
  }
  return { p12, password };
}

// Keep passwords off the argument list and out of error output. The paths
// below are generated in a private directory with no shell metacharacters.
function security(command) {
  execFileSync('/usr/bin/security', ['-iq'], { input: command + '\n', stdio: ['pipe', 'ignore', 'ignore'] });
}

export function withMacKeychain(credentials, build) {
  if (!credentials) {
    if (!hasMacIdentity()) throw Error('未安装 Work 固定签名证书，已停止发布。');
    return build();
  }
  const dir = mkdtempSync('/tmp/work-sign-');
  const keychain = join(dir, 'signing.keychain-db');
  const file = join(dir, 'work.p12');
  const pass = randomBytes(32).toString('hex');
  try {
    writeFileSync(file, credentials.p12, { encoding: 'base64', mode: 0o600, flag: 'wx' });
    security('create-keychain -p ' + pass + ' ' + keychain);
    try {
      security('unlock-keychain -p ' + pass + ' ' + keychain);
      security('import ' + file + ' -f pkcs12 -P ' + credentials.password + ' -x -T /usr/bin/codesign -k ' + keychain);
      rmSync(file);
      security('set-key-partition-list -S apple-tool:,apple: -s -k ' + pass + ' ' + keychain);
      if (!hasMacIdentity(keychain)) throw Error('导入的证书与 Work 固定签名身份不匹配。');
      return build(keychain);
    } finally {
      security('delete-keychain ' + keychain);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
