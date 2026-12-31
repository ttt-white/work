import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { checkWorkUI } from '../../../packages/work-ui/verify.mjs';

test('公共 UI 快照能独立校验并识别控件漂移与非法路径', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'work-ui-snapshot-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp('packages/plugin-sdk/ui', join(directory, 'ui'), { recursive: true });
  await cp('packages/plugin-sdk/work-ui.json', join(directory, 'work-ui.json'));
  checkWorkUI(directory);
  const input = join(directory, 'ui/components/ui/input.tsx');
  const original = await readFile(input, 'utf8');
  await writeFile(input, original + '\n// unrecorded local edit\n');
  assert.throws(() => checkWorkUI(directory), /input.tsx/);
  await writeFile(input, original);
  const manifest = JSON.parse(await readFile(join(directory, 'work-ui.json'), 'utf8'));
  manifest.files['../outside'] = 'invalid';
  await writeFile(join(directory, 'work-ui.json'), JSON.stringify(manifest));
  assert.throws(() => checkWorkUI(directory), /路径无效/);
});
