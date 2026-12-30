import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

export const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

// Include filenames and content hashes in a deterministic order. Do not follow
// links or include generated CLI/ZIP files, caches, reports or local profiles.
function fingerprint(root, names, accept) {
  const hash = createHash('sha256');
  function add(name) {
    if (!accept(name)) return;
    const path = join(root, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) add(name ? name + '/' + child : child);
    } else if (stat.isFile() || stat.isSymbolicLink()) {
      hash.update(JSON.stringify([name, stat.isFile() ? digest(path) : 'link:' + readlinkSync(path)]));
    }
  }
  for (const name of names) add(name);
  return hash.digest('hex');
}

const inputs = [
  'cmd',
  'internal',
  'packages/plugin-sdk',
  'packages/work-ui',
  'public',
  'resources',
  'scripts',
  'src',
  'go.mod',
  'go.sum',
  'index.html',
  'main.go',
  'mygo.config.ts',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.app.json',
  'tsconfig.json',
  'tsconfig.node.json',
  'vite.config.ts',
  'vite.mobile.config.ts',
];
export function sourceDigest(root = '.') {
  return fingerprint(
    root,
    inputs.filter((name) => existsSync(join(root, name))),
    (name) =>
      !/(^|\/)(\.build|\.DS_Store|node_modules|\.swiftpm)(\/|$)/.test(name) &&
      name !== 'packages/plugin-sdk/dist' &&
      !/^packages\/plugin-sdk\/(sdk_gen\.(zip|json)|\.sdk-[^/]*)$/.test(name) &&
      !/^resources\/[^/]+\/(bin\/(?:work|chat)(\.exe)?|frontend\.zip|\.pack-[^/]*)$/.test(name) &&
      !name.endsWith('_test.go') &&
      !name.startsWith('scripts/perf/'),
  );
}
export function treeDigest(root, accept = () => true) {
  return fingerprint(root, [''], accept);
}
