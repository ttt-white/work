import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sdkArchiveEnv } from '../../../scripts/build/sdk-archive.mjs';
import { sourceDigest } from '../../../scripts/perf/fingerprint.mjs';

test('desktop SDK tags preserve caller compiler flags and replace the source override', () => {
  const before = { GOFLAGS: '-trimpath -tags=custom,work_sdk_source -gcflags=all=-l' };
  const after = sdkArchiveEnv(before);
  assert.equal(after.GOFLAGS, '-trimpath -gcflags=all=-l -tags=work_sdk_archive,custom');
  assert.equal(sdkArchiveEnv(after).GOFLAGS, after.GOFLAGS);
  assert.ok(before.GOFLAGS.includes('work_sdk_source'));
});

test('SDK archives and receipts do not invalidate source fingerprints but editable kit files do', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'work-sdk-fingerprint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sdk = join(root, 'packages/plugin-sdk');
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, 'embed_source.go'), 'source allowlist');
  writeFileSync(join(sdk, 'README.md'), 'editable kit');
  const before = sourceDigest(root);
  for (const name of ['sdk_gen.zip', 'sdk_gen.json', '.sdk-pending']) writeFileSync(join(sdk, name), 'generated');
  assert.equal(sourceDigest(root), before);
  writeFileSync(join(sdk, 'README.md'), 'changed kit');
  assert.notEqual(sourceDigest(root), before);
});

test('shared host controls invalidate source fingerprints before SDK synchronization', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'work-ui-fingerprint-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const shared = join(root, 'packages/work-ui');
  mkdirSync(shared, { recursive: true });
  const control = join(shared, 'button.tsx');
  writeFileSync(control, 'export const Button = "before";');
  const before = sourceDigest(root);
  writeFileSync(control, 'export const Button = "after";');
  assert.notEqual(sourceDigest(root), before);
});
