import { desktopGoEnv } from './desktop-go.mjs';
import { recordCLI } from '../perf/artifacts.mjs';
import { sourceDigest } from '../perf/fingerprint.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { defaultPlatforms } from '../release/catalog.mjs';

const desktopTargets = ['darwin', 'linux', 'windows'].flatMap((os) => ['amd64', 'arm64'].map((arch) => [os, arch]));
const native = () => execFileSync('go', ['env', 'GOOS', 'GOARCH'], { encoding: 'utf8' }).trim().split(/\s+/);
const args = process.argv.slice(2);
const osIndex = args.indexOf('--os');
const selectedOS = osIndex < 0 ? undefined : args[osIndex + 1];
const targetIndex = args.indexOf('--targets');
const explicitTargets =
  targetIndex < 0
    ? undefined
    : args[targetIndex + 1]?.split(',').map((t) => {
        const [os, arch] = t.split('-');
        if (!desktopTargets.some(([o, a]) => o === os && a === arch)) throw Error('Invalid CLI target: ' + t);
        return [os, arch];
      });
if (targetIndex >= 0 && (!explicitTargets?.length || selectedOS || args.includes('--all')))
  throw Error('Use --targets os-arch[,os-arch]');
if (osIndex >= 0 && (!['darwin', 'linux', 'windows'].includes(selectedOS) || args.includes('--all'))) {
  throw Error('Use --os darwin|linux|windows, without --all');
}
// Direct mygo invocations don't tell buildCommand the selected platforms.
// Only narrow the list when the pnpm desktop wrapper knows the target.
const defaults = defaultPlatforms.map(({ os, arch }) => [os, arch]);
const targets =
  explicitTargets ??
  (selectedOS
    ? (process.env.WORK_RELEASE_ALL === '1' ? desktopTargets : defaults).filter(([os]) => os === selectedOS)
    : process.argv.includes('--all') || (process.argv.includes('--resources') && !process.env.WORK_NATIVE_BUILD)
      ? process.argv.includes('--all')
        ? desktopTargets
        : (process.env.WORK_BUILD_TARGETS?.split(',').map((t) => t.split('/')) ?? defaults)
      : [native()]);
if (!targets.length) throw Error('No CLI target selected; use --targets or --all for an explicit platform');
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
