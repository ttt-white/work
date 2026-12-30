// Run only on an existing release tag. Upload to a draft and verify every
// server-side digest before the updater can discover this release.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { repo, version } from './catalog.mjs';
import { compareVersions, releaseNotes } from './changelog.mjs';
import { digest, releaseDir, verifyRelease } from './verify.mjs';

const tag = 'v' + version;
const gh = (args, input) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      GH_REPO: repo,
      GH_PROMPT_DISABLED: '1',
      // The distribution credential needs access only to the public repo.
      ...(args[0] === 'api' && args[1].startsWith('repos/ttt-white/work-source') && process.env.WORK_SOURCE_TOKEN
        ? { GH_TOKEN: process.env.WORK_SOURCE_TOKEN }
        : {}),
    },
  }).trim();
assert.equal(process.argv[2], tag, 'Pass the version tag matching package.json');
verifyRelease();
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const api = 'repos/' + repo;
const source = 'repos/ttt-white/work-source';
assert.equal(gh(['api', source, '--jq', '.private']), 'true', 'Source repository must remain private');
assert.equal(gh(['api', api, '--jq', '.private']), 'false', 'Distribution repository must be public');
assert.equal(gh(['api', source + '/commits/' + tag, '--jq', '.sha']), head, 'Source tag points to another commit');
const published = JSON.parse(gh(['release', 'list', '--json', 'tagName,isLatest,isDraft', '--limit', '100']));
const latest = published.find((item) => item.isLatest);
if (latest) assert(compareVersions(version, latest.tagName.slice(1)) > 0, 'A newer or equal version is already published');
const previous = published.find((item) => item.tagName === tag);
if (previous) assert(previous.isDraft, 'A published release must never be overwritten');
const notes = releaseNotes(version);
// Public tags refer only to distribution documentation, never source commits.
const refs = JSON.parse(gh(['api', api + '/git/matching-refs/tags/' + tag]));
if (!refs.some((ref) => ref.ref === 'refs/tags/' + tag)) {
  const documentation = gh(['api', api + '/git/ref/heads/main', '--jq', '.object.sha']);
  gh(
    ['api', api + '/git/refs', '--method', 'POST', '--input', '-'],
    JSON.stringify({ ref: 'refs/tags/' + tag, sha: documentation }),
  );
}
const options = ['--verify-tag', '--title', 'Work ' + version, '--notes-file', '-'];
gh(['release', previous ? 'edit' : 'create', tag, '--draft', ...options], notes);
const draftID = gh(['release', 'view', tag, '--json', 'databaseId', '--jq', '.databaseId']);
assert(/^[0-9]+$/.test(draftID), 'Missing release ID');
const files = readdirSync(releaseDir).sort();
const hashes = new Map(files.map((name) => [name, 'sha256:' + digest(join(releaseDir, name))]));
const draft = () => {
  // Read native REST asset digests, including when gh omits them in its JSON projection.
  const data = JSON.parse(gh(['api', api + '/releases/' + draftID]));
  assert(data.draft && data.tag_name === tag, 'Expected a draft for the current tag');
  for (const item of data.assets) assert(hashes.has(item.name), 'Unexpected draft asset: ' + item.name);
  return new Map(data.assets.map((asset) => [asset.name, asset.state === 'uploaded' ? asset.digest : null]));
};
for (let attempt = 1; attempt <= 3; attempt++) {
  const remote = draft();
  const remaining = files.filter((name) => remote.get(name) !== hashes.get(name));
  if (!remaining.length) break;
  console.log('上传 ' + remaining.length + ' 个文件，第 ' + attempt + ' 次');
  try {
    gh(['release', 'upload', tag, '--clobber', ...remaining.map((name) => join(releaseDir, name))]);
  } catch (error) {
    if (attempt === 3) throw error;
    await delay(3000 * attempt);
  }
}
assert.deepEqual(draft(), hashes, 'GitHub digests do not match the signed distribution');
assert.equal(gh(['api', source + '/commits/' + tag, '--jq', '.sha']), head, 'Source tag changed during upload');
console.log(gh(['release', 'edit', tag, '--draft=false', '--latest', '--verify-tag']));
console.log(gh(['release', 'view', tag, '--json', 'url', '--jq', '.url']));
