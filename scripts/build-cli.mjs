import { desktopGoEnv } from './desktop-go.mjs';
import { recordCLI } from './perf/artifacts.mjs';
import { sourceDigest } from './perf/fingerprint.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const desktopTargets = ['darwin', 'linux', 'windows'].flatMap((os) => ['amd64', 'arm64'].map((arch) => [os, arch]));
const native = () => execFileSync('go', ['env', 'GOOS', 'GOARCH'], { encoding: 'utf8' }).trim().split(/\s+/);
const args = process.argv.slice(2);
const osIndex = args.indexOf('--os');
const selectedOS = osIndex < 0 ? undefined : args[osIndex + 1];
if (osIndex >= 0 && (!['darwin', 'linux', 'windows'].includes(selectedOS) || args.includes('--all'))) {
  throw Error('Use --os darwin|linux|windows, without --all');
}
// Direct mygo invocations don't tell buildCommand the selected platforms.
// Only narrow the list when the pnpm desktop wrapper knows the target.
const targets = selectedOS
  ? desktopTargets.filter(([os]) => os === selectedOS)
  : process.argv.includes('--all') || (process.argv.includes('--resources') && !process.env.WORK_NATIVE_BUILD)
    ? desktopTargets
    : [native()];
// The standalone IPC client only uses encoding/json's v1 API. Keep the
// desktop renderer and remote router on the normal toolchain defaults.
const experiments = process.env.GOEXPERIMENT?.split(',').filter(Boolean) ?? [];
if (process.env.WORK_CLI_DEFAULT_JSON !== '1' && !experiments.some((flag) => /^(no)?jsonv2$/.test(flag))) {
  experiments.push('nojsonv2');
}
const source = sourceDigest();
const buildEnv = desktopGoEnv();
for (const [os, arch] of targets) {
  const dir = join('resources', os + '-' + arch, 'bin');
  const file = join(dir, os === 'windows' ? 'work.exe' : 'work');
  const env = { ...buildEnv, GOEXPERIMENT: experiments.join(','), GOOS: os, GOARCH: arch, CGO_ENABLED: '0' };
  const deps = execFileSync('go', ['list', '-deps', './cmd/work'], { env, encoding: 'utf8' }).split(/\s+/);
  const forbidden = deps.filter((dep) => /^(github\.com\/egoist\/mygo(?:\/|$)|ttjl\/work\/internal\/backend)|sqlite/i.test(dep));
  if (forbidden.length) throw new Error('Desktop dependencies in CLI: ' + forbidden.join(', '));
  mkdirSync(dir, { recursive: true });
  execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', file, './cmd/work'], { env, stdio: 'inherit' });
  recordCLI(os + '-' + arch, file, source);
  console.log(file, (statSync(file).size / 2 ** 20).toFixed(2), 'MiB');
}
