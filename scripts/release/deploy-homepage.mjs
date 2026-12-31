// Deploy the latest stable website through the public repository's Pages workflow.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { repo, version } from './catalog.mjs';

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();
assert.equal(gh(['api', 'repos/' + repo, '--jq', '.private']), 'false', 'Work repository must be public');
const published = JSON.parse(gh(['api', 'repos/' + repo + '/releases/latest']));
assert.equal(published.tag_name, 'v' + version, 'Publish this version before deploying its website');
assert(!published.draft && !published.prerelease);
gh(['workflow', 'run', 'homepage.yml', '--repo', repo, '--ref', 'main']);
console.log('Website deployment requested. Check the Homepage workflow in ' + repo);
