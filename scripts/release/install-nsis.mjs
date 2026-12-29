// Pin the last Intel Homebrew bottle instead of compiling its dependency tree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

assert.equal(process.platform, 'darwin', 'NSIS bottle requires macOS');
// Homebrew/homebrew-core@0bdadeb075d31c3277b11c4754d00d5076ea3987
// Formula/m/makensis.rb: makensis 3.12, sonoma bottle, rebuild 1.
const sha256 = '9b482291c76d7965a7c535ee2fddbca5f76a0e018100f6f4950ab92c25967e1d';
const get = async (url, options) => {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(120_000) });
  assert(response.ok, 'Download failed: ' + response.status + ' ' + url);
  return response;
};
const { token } = await (await get('https://ghcr.io/token?service=ghcr.io&scope=repository:homebrew/core/makensis:pull')).json();
const response = await get('https://ghcr.io/v2/homebrew/core/makensis/blobs/sha256:' + sha256, {
  headers: { Authorization: 'Bearer ' + token },
});
const bytes = Buffer.from(await response.arrayBuffer());
assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, 'NSIS bottle checksum mismatch');
const root = resolve(process.env.RUNNER_TEMP ?? 'build', 'work-nsis-3.12');
mkdirSync(root, { recursive: true });
const archive = join(root, 'bottle.tar.gz');
writeFileSync(archive, bytes);
execFileSync('tar', ['-xzf', archive, '-C', root]);
const bin = join(root, 'makensis/3.12/bin');
const nsis = join(root, 'makensis/3.12/share/nsis');
const env = { ...process.env, NSISDIR: nsis };
assert.equal(execFileSync(join(bin, 'makensis'), ['-VERSION'], { env, encoding: 'utf8' }).trim(), 'v3.12');
// Exercise the bundled headers, plugins and Windows stubs as well as the binary.
const check = mkdtempSync(join(tmpdir(), 'work-nsis-check-'));
try {
  writeFileSync(
    join(check, 'check.nsi'),
    [
      '!include MUI2.nsh',
      'Name "Work NSIS check"',
      'OutFile check.exe',
      '!insertmacro MUI_PAGE_INSTFILES',
      '!insertmacro MUI_LANGUAGE English',
      'Section',
      'SectionEnd',
      '',
    ].join('\n'),
  );
  execFileSync(join(bin, 'makensis'), ['-V2', 'check.nsi'], { cwd: check, env, stdio: 'inherit' });
} finally {
  rmSync(check, { recursive: true, force: true });
}
if (process.env.GITHUB_PATH) appendFileSync(process.env.GITHUB_PATH, bin + '\n');
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, 'NSISDIR=' + nsis + '\n');
console.log('NSIS 3.12: checksum and installer smoke test passed');
console.log('PATH entry: ' + bin);
console.log('NSISDIR=' + nsis);
