import { execFileSync } from 'node:child_process';

// Keep the compiler defaults for dev, mobile and explicit compiler overrides.
// In packaged builds limit duplicated inlined code, retaining inlining for
// terminal encoding, the resource reader and common byte/string operations.
export function desktopGoEnv(env = process.env) {
  if (env.WORK_GO_DEFAULTS === '1') return env;
  const flags = env.GOFLAGS ?? execFileSync('go', ['env', 'GOFLAGS'], { encoding: 'utf8' }).trim();
  if (flags.includes('-gcflags')) return env;
  const hot = ['encoding/base64', 'compress/flate', 'bytes', 'strings'];
  const GOFLAGS = [flags, '-gcflags=all=-l', ...hot.map((pkg) => '-gcflags=' + pkg + '=-l=0')].filter(Boolean).join(' ');
  return { ...env, GOFLAGS };
}
