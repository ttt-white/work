import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

// codesign uses the user's search list to build the certificate chain even
// when --keychain restricts the signing identity to one file.
function withSearchList(keychain, build) {
  const args = ['list-keychains', '-d', 'user'];
  const previous = execFileSync('/usr/bin/security', args, { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const setList = (paths) => execFileSync('/usr/bin/security', [...args, '-s', ...paths]);
  try {
    setList([keychain, ...previous]);
    return build(keychain);
  } finally {
    setList(previous);
  }
}

export function withMacKeychain(credentials, build) {
  if (!credentials) {
    if (!hasMacIdentity(undefined, { distribution: true }))
      throw Error('未安装 Work 团队的 Developer ID Application 证书及私钥，已停止发布。');
    return build();
  }
  const dir = mkdtempSync(join(realpathSync('/tmp'), 'work-sign-'));
  const keychain = join(dir, 'signing.keychain-db');
  const file = join(dir, 'work.p12');
  const pass = randomBytes(32).toString('hex');
  try {
    writeFileSync(file, credentials.p12, { encoding: 'base64', mode: 0o600, flag: 'wx' });
    security('create-keychain -p ' + pass + ' ' + keychain);
    try {
      security('set-keychain-settings -lut 3600 ' + keychain);
      security('unlock-keychain -p ' + pass + ' ' + keychain);
      security('import ' + file + ' -f pkcs12 -P ' + credentials.password + ' -x -T /usr/bin/codesign -k ' + keychain);
      rmSync(file);
      security('set-key-partition-list -S apple-tool:,apple: -s -k ' + pass + ' ' + keychain);
      if (!hasMacIdentity(keychain, { distribution: true }))
        throw Error('导入的证书必须是 Work 团队的 Developer ID Application 证书，并包含私钥。');
      return withSearchList(keychain, build);
    } finally {
      security('delete-keychain ' + keychain);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
