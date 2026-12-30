import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageSizeLimit } from './audit-desktop.mjs';
import { compareVersions } from './changelog.mjs';
import { repo, version } from './catalog.mjs';
import { releaseDir } from './verify.mjs';

function largest(file) {
  const zip = file.endsWith('.zip');
  const lines = execFileSync(zip ? 'unzip' : 'tar', zip ? ['-l', file] : ['-tvzf', file], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  }).split('\n');
  const entries = lines.flatMap((line) => {
    const match = zip
      ? /^\s*(\d+)\s+\d{2,4}-\d\d-\d{2,4}\s+\d\d:\d\d\s+(.+)$/.exec(line)
      : (/^-\S*\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+\S+\s+(.+)$/.exec(line) ??
        /^-\S*\s+\S+\s+(\d+)\s+\d{4}-\d\d-\d\d\s+\S+\s+(.+)$/.exec(line));
    return match && !match[2].endsWith('/') ? [{ bytes: Number(match[1]), name: match[2] }] : [];
  });
  assert(entries.length, 'Cannot inspect package contents: ' + file);
  return entries.sort((a, b) => b.bytes - a.bytes).slice(0, 5);
}
function contentArchive(dir, name) {
  if (/\.(zip|tar\.gz)$/.test(name)) return join(dir, name);
  const os = name.endsWith('.dmg') ? 'darwin' : name.endsWith('.exe') ? 'windows' : 'linux';
  const arch = /(?:arm64|aarch64)/.test(name) ? 'arm64' : 'amd64';
  const file = join(dir, 'work-' + version + '-' + os + '-' + arch + '.tar.gz');
  assert(existsSync(file), 'Missing corresponding update archive: ' + name);
  return file;
}
export function sizeReport(dir, previous) {
  const names = readdirSync(dir)
    .filter((name) => /\.(zip|tar\.gz|dmg|exe|deb|rpm|delta)$/.test(name))
    .sort();
  const previousVersion = previous?.tag_name?.replace(/^v/, '');
  const lines = [
    '## Work ' + version + ' 下载包体积',
    '',
    '阈值：20,000,000 字节；差异按上一正式版同平台、同格式下载包计算。',
    '',
    '| 文件 | 字节 | 较上一正式版 | 状态 |',
    '| --- | ---: | ---: | --- |',
  ];
  const details = [];
  for (const name of names) {
    const bytes = statSync(join(dir, name)).size;
    const old =
      previous?.assets.find((asset) => asset.name.replaceAll(previousVersion, version) === name) ??
      (name.startsWith('work-plugin-') ? previous?.assets.find((asset) => /^work-plugin-.*\.zip$/.test(asset.name)) : undefined);
    const difference = old
      ? (bytes >= old.size ? '+' : '') + (bytes - old.size).toLocaleString('en-US') + ' B (' + previous.tag_name + ')'
      : '无可比包';
    const over = bytes > packageSizeLimit;
    lines.push(
      '| ' + name + ' | ' + bytes.toLocaleString('en-US') + ' | ' + difference + ' | ' + (over ? '⚠ 超过 20 MB' : '通过') + ' |',
    );
    if (!over) continue;
    const message = name + '：' + bytes + ' 字节；较上一正式版 ' + difference;
    console.warn((process.env.GITHUB_ACTIONS ? '::warning::' : '') + '包体积提醒：' + message);
    const archive = contentArchive(dir, name);
    details.push(
      '',
      '### ' + name,
      '',
      message,
      '',
      '主要占用（对应归档解压后的前五个文件，非下载大小）：',
      '',
      ...largest(archive).map((file) => '- ' + file.name + '：' + file.bytes.toLocaleString('en-US') + ' B'),
    );
  }
  return [...lines, ...details, ''].join('\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const releases = process.env.WORK_PREVIOUS_RELEASE
    ? [JSON.parse(readFileSync(process.env.WORK_PREVIOUS_RELEASE, 'utf8'))]
    : JSON.parse(
        execFileSync('gh', ['api', 'repos/' + repo + '/releases?per_page=100'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }),
      );
  const previous = releases
    .filter(
      (item) =>
        !item.draft &&
        !item.prerelease &&
        /^v\d+\.\d+\.\d+$/.test(item.tag_name) &&
        compareVersions(item.tag_name.slice(1), version) < 0,
    )
    .sort((a, b) => compareVersions(b.tag_name.slice(1), a.tag_name.slice(1)))[0];
  const report = sizeReport(releaseDir, previous);
  writeFileSync('build/release-size-report.md', report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  console.log(report);
}
