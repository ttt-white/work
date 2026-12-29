// Publish generated website files only. Never push a source checkout to Pages.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { repo, version } from './catalog.mjs';

const api = (path, data, method) => {
  const args = ['api', 'repos/' + repo + (path ? '/' + path : '')];
  if (method) args.push('--method', method);
  if (data !== undefined) args.push('--input', '-');
  const output = execFileSync('gh', args, {
    input: data === undefined ? undefined : JSON.stringify(data),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return output.trim() ? JSON.parse(output) : undefined;
};
const optional = (path) => {
  try {
    return api(path);
  } catch (error) {
    if (String(error.stderr).includes('HTTP 404')) return undefined;
    throw error;
  }
};
assert.equal(api('').private, false, 'Website distribution repository must be public');
const published = api('releases/latest');
assert.equal(published.tag_name, 'v' + version, 'Publish this version before deploying its website');
assert(!published.draft && !published.prerelease);
mkdirSync('build', { recursive: true });
writeFileSync('build/published.json', JSON.stringify(published));
execFileSync('pnpm', ['build:homepage'], {
  stdio: 'inherit',
  env: { ...process.env, WORK_SITE_RELEASE: 'build/published.json' },
});
const allowed = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.woff',
  '.woff2',
  '.ico',
  '.txt',
  '.avif',
  '.webm',
  '.mp4',
]);
const files = [];
const walk = (folder, prefix = '') => {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const relative = prefix + name;
    const stat = lstatSync(path);
    assert(!stat.isSymbolicLink(), 'Website may not contain symlinks');
    if (stat.isDirectory()) walk(path, relative + '/');
    else {
      assert(allowed.has(extname(name)), 'Unexpected website file: ' + relative);
      files.push({ path: relative, content: readFileSync(path).toString('base64') });
    }
  }
};
walk('build/homepage');
files.push({ path: '.nojekyll', content: '' });
const tree = [];
for (const file of files) {
  const blob = api('git/blobs', { content: file.content, encoding: 'base64' });
  tree.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
}
const previous = optional('git/ref/heads/gh-pages');
const commit = api('git/commits', {
  message: 'deploy: Work ' + version + ' 官网',
  tree: api('git/trees', { tree }).sha,
  parents: previous ? [previous.object.sha] : [],
});
if (previous) api('git/refs/heads/gh-pages', { sha: commit.sha, force: false }, 'PATCH');
else api('git/refs', { ref: 'refs/heads/gh-pages', sha: commit.sha });
const config = { build_type: 'legacy', source: { branch: 'gh-pages', path: '/' } };
if (optional('pages')) api('pages', config, 'PUT');
else {
  try {
    api('pages', config, 'POST');
  } catch (error) {
    if (!String(error.stderr).includes('HTTP 409')) throw error;
    // Pages may already exist when a preceding lookup returns 404.
    api('pages', config, 'PUT');
  }
}
console.log('Published ' + files.length + ' generated website files: ' + commit.sha);
console.log('https://ttt-white.github.io/work/');
