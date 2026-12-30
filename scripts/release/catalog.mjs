import { readFileSync } from 'node:fs';

export const updates = JSON.parse(readFileSync(new URL('./updates.json', import.meta.url), 'utf8'));
export const repo = updates.github;
export const home = 'https://ttt-white.github.io/work/';
export const releases = 'https://github.com/' + repo + '/releases';
export const sdk = JSON.parse(readFileSync(new URL('../../packages/plugin-sdk/package.json', import.meta.url), 'utf8'));
export const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
export const stable = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
export const allPlatforms = ['darwin', 'windows', 'linux'].flatMap((os) =>
  ['arm64', 'amd64'].map((arch) => ({ os, arch, target: os + '-' + arch })),
);
export const defaultPlatforms = allPlatforms.filter(({ target }) => ['darwin-arm64', 'windows-amd64'].includes(target));
// Explicit opt-in retains the source project's other platform build paths.
export const platforms = process.env.WORK_RELEASE_ALL === '1' ? allPlatforms : defaultPlatforms;

// The website, release notes and asset verifier share exactly the same filenames.
export function assets(v = version, sdkVersion = sdk.version) {
  if (!stable.test(v) || !stable.test(sdkVersion)) throw Error('正式版本号须为 X.Y.Z');
  const desktop = {},
    cli = {};
  for (const { os, arch, target } of platforms) {
    desktop[target] =
      os === 'darwin'
        ? 'work-' + v + '-' + arch + '.dmg'
        : os === 'windows'
          ? 'work-setup-' + v + '-' + arch + '.exe'
          : 'work-' + v + '-' + target + '.tar.gz';
    cli[target] = 'work-cli-' + v + '-' + target + '.zip';
  }
  return {
    desktop,
    cli,
    plugin: sdk.name + '-' + sdkVersion + '.zip',
    relay: 'work-relay-linux.tar.gz',
    sums: 'SHA256SUMS',
    host: 'work-host-' + v + '-windows-amd64.zip',
    hostInstaller: 'install-work-host-' + v + '.ps1',
    hostManifest: 'work-host-' + v + '-windows-amd64.json',
  };
}
