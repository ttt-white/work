// Upload to a draft and verify every server-side digest before publication.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { repo, version } from './catalog.mjs';
import { compareVersions, releaseNotes } from './changelog.mjs';
import { digest, releaseDir, verifyRelease } from './verify.mjs';

export async function publishRelease({ gh, head, version, notes, hashes, directory, retryDelay = delay }) {
  const tag = 'v' + version;
  const api = 'repos/' + repo;
  assert.equal(gh(['api', api, '--jq', '.private']), 'false', 'Work repository must be public');
  const checkTag = () =>
    assert.equal(gh(['api', api + '/commits/' + tag, '--jq', '.sha']), head, 'Release tag points to another source commit');
  checkTag();
  const published = JSON.parse(gh(['release', 'list', '--json', 'tagName,isLatest,isDraft', '--limit', '100']));
  const latest = published.find((item) => item.isLatest);
  if (latest) assert(compareVersions(version, latest.tagName.slice(1)) > 0, 'A newer or equal version is already published');
  const previous = published.find((item) => item.tagName === tag);
  if (previous) assert(previous.isDraft, 'A published release must never be overwritten');
  const options = ['--verify-tag', '--title', 'Work ' + version, '--notes-file', '-'];
  gh(['release', previous ? 'edit' : 'create', tag, '--draft', ...options], notes);
  const draftID = gh(['release', 'view', tag, '--json', 'databaseId', '--jq', '.databaseId']);
  assert(/^[0-9]+$/.test(draftID), 'Missing release ID');
  const draft = () => {
    const data = JSON.parse(gh(['api', api + '/releases/' + draftID]));
    assert(data.draft && data.tag_name === tag, 'Expected a draft for the current tag');
    for (const item of data.assets) assert(hashes.has(item.name), 'Unexpected draft asset: ' + item.name);
    return new Map(data.assets.map((asset) => [asset.name, asset.state === 'uploaded' ? asset.digest : null]));
  };
  const files = [...hashes.keys()];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const remote = draft();
    const remaining = files.filter((name) => remote.get(name) !== hashes.get(name));
    if (!remaining.length) break;
    console.log('上传 ' + remaining.length + ' 个文件，第 ' + attempt + ' 次');
    try {
      gh(['release', 'upload', tag, '--clobber', ...remaining.map((name) => join(directory, name))]);
    } catch (error) {
      if (attempt === 3) throw error;
      await retryDelay(3000 * attempt);
    }
  }
  assert.deepEqual(draft(), hashes, 'GitHub digests do not match the signed distribution');
  checkTag();
  gh(['release', 'edit', tag, '--draft=false', '--latest', '--verify-tag']);
  return gh(['release', 'view', tag, '--json', 'url', '--jq', '.url']);
}

async function main() {
  assert.equal(process.argv[2], 'v' + version, 'Pass the version tag matching package.json');
  verifyRelease();
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const gh = (args, input) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      env: { ...process.env, GH_REPO: repo, GH_PROMPT_DISABLED: '1' },
    }).trim();
  const files = readdirSync(releaseDir).sort();
  const hashes = new Map(files.map((name) => [name, 'sha256:' + digest(join(releaseDir, name))]));
  console.log(await publishRelease({ gh, head, version, notes: releaseNotes(version), hashes, directory: releaseDir }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
