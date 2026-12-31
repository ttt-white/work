// Import historical releases without changing tags or signed asset bytes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { repo } from './catalog.mjs';

const [source, tag] = process.argv.slice(2);
assert.equal(source, 'ttt-white/work-distribution-backup-20261231', 'Unexpected migration source');
assert(/^v\d+\.\d+\.\d+$/.test(tag), 'Expected a stable tag');
assert(source !== repo);
const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }).trim();
const api = (path, data, method) => {
  const args = ['api', path];
  if (method) args.push('--method', method);
  if (data) args.push('--input', '-');
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', input: data && JSON.stringify(data) }));
};
const original = api('repos/' + source + '/releases/tags/' + tag);
assert(!original.draft && !original.prerelease && original.tag_name === tag);
assert(original.assets.length > 0);
// The source repository already has this tag. Never create or move it.
api('repos/' + repo + '/commits/' + tag);
const expected = new Map(
  original.assets.map((asset) => {
    assert.equal(basename(asset.name), asset.name);
    assert(/^sha256:[a-f0-9]{64}$/.test(asset.digest), 'Missing original digest');
    return [asset.name, asset];
  }),
);
assert.equal(expected.size, original.assets.length);
const read = () => {
  try {
    return api('repos/' + repo + '/releases/tags/' + tag);
  } catch (error) {
    if (String(error.stderr).includes('HTTP 404')) return undefined;
    throw error;
  }
};
const verify = (release) => {
  assert.equal(release.tag_name, tag);
  assert.equal(release.assets.length, expected.size, 'Missing or extra historical assets');
  for (const asset of release.assets) {
    const old = expected.get(asset.name);
    assert(old, 'Unexpected historical asset');
    assert.equal(asset.state, 'uploaded');
    assert.equal(asset.size, old.size, 'Historical asset size changed');
    assert.equal(asset.digest, old.digest, 'Historical asset digest changed');
  }
  assert.equal(release.name, original.name);
  assert.equal(release.body || '', original.body || '');
};
let release = read();
if (release && !release.draft) {
  verify(release);
  console.log(tag + ' already migrated and verified');
} else {
  release ||= api(
    'repos/' + repo + '/releases',
    { tag_name: tag, name: original.name, body: original.body, draft: true, prerelease: false, make_latest: 'false' },
    'POST',
  );
  for (const asset of release.assets) assert(expected.has(asset.name), 'Unexpected draft asset');
  const folder = join('build', 'history-migration', tag);
  mkdirSync(folder, { recursive: true });
  for (const old of original.assets) {
    const existing = release.assets.find((asset) => asset.name === old.name);
    if (existing?.digest === old.digest && existing.size === old.size && existing.state === 'uploaded') continue;
    const path = join(folder, old.name);
    gh(['release', 'download', tag, '--repo', source, '--pattern', old.name, '--dir', folder, '--clobber']);
    assert.equal(statSync(path).size, old.size);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    assert.equal('sha256:' + hash.digest('hex'), old.digest);
    gh(['release', 'upload', tag, '--repo', repo, '--clobber', path]);
  }
  verify(read());
  api('repos/' + repo + '/releases/' + release.id, { draft: false, make_latest: 'false' }, 'PATCH');
  verify(read());
  console.log(tag + ' migrated ' + expected.size + ' assets with matching SHA-256 digests');
}
