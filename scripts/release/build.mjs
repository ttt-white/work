import { assembleRelease, buildPlatform, groups, prepareRelease } from './pipeline.mjs';

// The private key reaches only the platform signing subprocess, never frontend
// tooling, dependency installation, test jobs, receipts or uploaded artifacts.
const key = process.env.MYGO_UPDATER_PRIVATE_KEY;
delete process.env.MYGO_UPDATER_PRIVATE_KEY;
const [mode = 'full', os, ...extra] = process.argv.slice(2);
if (!['full', 'prepare', 'platform', 'warm', 'assemble'].includes(mode) || extra.length) throw Error('Unknown release command');
if (['platform', 'warm'].includes(mode) ? !groups.includes(os) : os !== undefined) throw Error('Unexpected platform argument');
if (['full', 'platform'].includes(mode) && !key?.trim()) throw Error('请提供 MYGO_UPDATER_PRIVATE_KEY，未签名的包不会发布。');
if (mode === 'prepare') prepareRelease();
if (mode === 'platform' || mode === 'warm') await buildPlatform(os, key, { warm: mode === 'warm' });
if (mode === 'assemble') assembleRelease();
if (mode === 'full') {
  prepareRelease();
  for (const platform of groups) await buildPlatform(platform, key, { prepared: true });
  assembleRelease();
}
