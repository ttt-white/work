import { execFileSync } from 'node:child_process';

export const sdkArchiveFiles = ['packages/plugin-sdk/sdk_gen.zip', 'packages/plugin-sdk/sdk_gen.json'];

// Preserve caller tags; MyGo carries GOFLAGS tags into its production build.
export function sdkArchiveEnv(env) {
  const flags = env.GOFLAGS ?? execFileSync('go', ['env', 'GOFLAGS'], { encoding: 'utf8', env }).trim();
  const tags = ['work_sdk_archive'];
  const rest = flags.replace(/(?:^|\s)-{1,2}tags=(?:'([^']*)'|"([^"]*)"|(\S+))/g, (_, single, double, plain) => {
    tags.push(...(single ?? double ?? plain).split(/[ ,]+/).filter(Boolean));
    return '';
  });
  return {
    ...env,
    GOFLAGS: [rest.trim(), '-tags=' + [...new Set(tags.filter((t) => t !== 'work_sdk_source'))].join(',')]
      .filter(Boolean)
      .join(' '),
  };
}

export function prepareSDKArchive(env) {
  const [GOOS, GOARCH] = execFileSync('go', ['env', 'GOHOSTOS', 'GOHOSTARCH'], { encoding: 'utf8', env }).trim().split(/\s+/);
  execFileSync('go', ['run', '-tags=work_sdk_source', './scripts/build/pack-sdk-archive'], {
    env: { ...env, GOOS, GOARCH, CGO_ENABLED: '0' },
    stdio: 'inherit',
  });
  return sdkArchiveEnv(env);
}
