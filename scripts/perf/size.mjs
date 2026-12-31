import { existsSync, globSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { brotliCompressSync, gzipSync, brotliDecompressSync, gunzipSync } from 'node:zlib';
import { allPlatforms, platforms } from '../release/catalog.mjs';
import { digest, verifyArtifact, verifyCLI, verifyTree } from './artifacts.mjs';
import { sourceDigest } from './fingerprint.mjs';
import { initialFiles, mib, MiB, option, report } from './report.mjs';

const root = option('out', 'build');
const mobileRoot = option('mobile-out', 'build');
const all = process.argv.includes('--release');
const local = process.argv.includes('--resources-only');
const baselineFile = option('baseline', '');
const baseline = baselineFile ? JSON.parse(readFileSync(baselineFile, 'utf8')).results : [];
if (!Array.isArray(baseline)) throw Error('Expected a size report in --baseline');
if (all && local) throw Error('--release requires all artifacts');
const source = sourceDigest();
const rows = [];
function measure(path) {
  const meta = statSync(path);
  if (!meta.isDirectory()) return meta.size;
  return readdirSync(path).reduce((sum, name) => sum + measure(join(path, name)), 0);
}
function budget(label, limit, paths, required = all) {
  const present = paths.length && paths.every(existsSync);
  const bytes = present ? paths.reduce((total, p) => total + measure(p), 0) : null;
  const status =
    bytes === null ? (required ? 'missing' : 'skipped') : (limit === null || bytes <= limit * MiB) && bytes > 0 ? 'pass' : 'over';
  const row = { label, limit, MiB: bytes === null ? null : mib(bytes), status, bytes, paths };
  rows.push(row);
  return row;
}
function verify(row, issue) {
  if (!issue) return;
  row.reason = issue;
  if (all || local) row.status = 'stale';
  else if (row.status === 'pass') row.status = 'unverified';
}
const manifest = 'dist/.vite/manifest.json';
const scripts = existsSync(manifest)
  ? initialFiles(JSON.parse(readFileSync(manifest, 'utf8'))).map((file) => join('dist', file))
  : [];
const entry = budget('Desktop static JS', 1.5, scripts, true);
if (entry.bytes) verify(entry, verifyTree('build', 'web', 'dist', source));
const frontend = budget('Desktop frontend.zip', 10, ['build/frontend.zip'], true);
if (frontend.bytes) frontend.sha256 = digest(frontend.paths[0]);
const version = existsSync(manifest) ? digest(manifest) : null;
function check(row, target, installer = false) {
  if (!row.bytes) return;
  const issue =
    installer && row.paths.length !== 1
      ? 'multiple installers'
      : verifyArtifact(root, target, frontend.sha256, version, installer ? basename(row.paths[0]) : undefined, source);
  verify(row, issue);
}
// Local resource probes can run on a host outside the release matrix.
for (const { os, arch, target } of local ? allPlatforms : platforms) {
  const native =
    os === (process.platform === 'win32' ? 'windows' : process.platform) &&
    arch === (process.arch === 'x64' ? 'amd64' : process.arch);
  if (local && !native) continue;
  const path = join('resources', target, 'bin', os === 'windows' ? 'work.exe' : 'work');
  const row = budget('CLI ' + os + '/' + arch, 3.5, [path], all || native);
  if (row.bytes) verify(row, verifyCLI(target, path, source));
}
function desktop() {
  const match = (pattern) => globSync(pattern, { cwd: root }).map((name) => join(root, name));
  check(budget('macOS ARM64', 35, match('darwin-arm64/Work.app')), 'darwin-arm64');
  // Report the single-architecture download separately; existing budgets stay unchanged.
  check(budget('macOS ARM64 DMG', null, match('darwin-arm64/*.dmg')), 'darwin-arm64', true);
  check(budget('Windows x64 installer', 12, match('windows-amd64/*-setup-*.exe')), 'windows-amd64', true);
  if (!platforms.some(({ target }) => target === 'linux-amd64')) return;
  // Universal is a separate optional build, even when all architectures are requested.
  if (existsSync(join(root, 'darwin-universal'))) {
    check(budget('macOS Universal', 60, match('darwin-universal/Work.app')), 'darwin-universal');
    check(budget('Universal DMG', 22, match('darwin-universal/*.dmg')), 'darwin-universal', true);
  }
  const dir = join(root, 'linux-amd64');
  const list = join(dir, '.mygo-files');
  const names = existsSync(list) ? readFileSync(list, 'utf8').trim().split(/\r?\n/) : [];
  if (names.some((name) => !name || name === '.' || name === '..' || /[\\/]/.test(name)))
    throw Error('Invalid Linux distribution manifest');
  check(
    budget(
      'Linux x64 installed',
      36,
      names.map((name) => join(dir, name)),
    ),
    'linux-amd64',
  );
}
function mobile() {
  const site = join(mobileRoot, 'mobile/site');
  const wasm = globSync('mobile/site/assets/*.wasm', { cwd: mobileRoot }).map((path) => join(mobileRoot, path));
  const row = budget('Mobile WASM', 11, wasm);
  if (!wasm.length) return;
  if (wasm.length !== 1) {
    verify(row, 'multiple WASM assets');
    return;
  }
  verify(row, verifyTree(mobileRoot, 'mobile', site, source));
  // Pairing loads the entry, module preloads and its dedicated WASM worker.
  // Lazy workbench, Markdown and QR chunks have separate loading boundaries.
  const html = readFileSync(join(site, 'index.html'), 'utf8');
  const startup = new Set(
    [...html.matchAll(/(?:src|href)="\/mobile\/(assets\/[\w.-]+\.js)"/g)].map((match) => join(site, match[1])),
  );
  for (const name of readdirSync(join(site, 'assets')))
    if (/^worker-[\w-]+\.js$/.test(name)) startup.add(join(site, 'assets', name));
  const initialBytes = [...startup].reduce((sum, path) => sum + gzipSync(readFileSync(path), { level: 9 }).length, 0);
  const initial = {
    label: 'Mobile initial JS Gzip',
    limit: 110 / 1024,
    MiB: mib(initialBytes),
    bytes: initialBytes,
    paths: [...startup],
    status: startup.size < 3 ? 'missing' : initialBytes <= 110 * 1024 ? 'pass' : 'over',
  };
  rows.push(initial);
  const binary = readFileSync(wasm[0]);
  const hasBr = existsSync(wasm[0] + '.br'),
    hasGz = existsSync(wasm[0] + '.gz');
  const brotli = hasBr ? readFileSync(wasm[0] + '.br') : brotliCompressSync(binary);
  const compressed = hasGz ? readFileSync(wasm[0] + '.gz') : gzipSync(binary, { level: 9 });
  const br = brotli.length,
    gzip = compressed.length;
  let status = br <= 2.2 * MiB && gzip <= 3 * MiB ? 'pass' : 'over',
    reason;
  for (const name of readdirSync(join(site, 'assets'))) {
    if (!/\.(js|css|wasm)$/.test(name)) continue;
    const path = join(site, 'assets', name);
    const raw = readFileSync(path);
    for (const [ext, decompress] of [
      ['br', brotliDecompressSync],
      ['gz', gunzipSync],
    ]) {
      const file = path + '.' + ext;
      if (!existsSync(file)) {
        if (all) {
          status = 'missing';
          reason = 'run pnpm compress:mobile';
        }
        continue;
      }
      try {
        if (!decompress(readFileSync(file)).equals(raw)) throw Error();
      } catch {
        status = 'stale';
        reason = 'compressed asset differs: ' + name;
      }
    }
  }
  rows.push({ label: 'Mobile WASM Brotli', limit: 2.2, MiB: mib(br), status, bytes: br, reason, precompressed: hasBr && hasGz });
  rows.push({
    label: 'Mobile WASM Gzip',
    limit: 3,
    MiB: mib(gzip),
    status: gzip <= 3 * MiB ? 'pass' : 'over',
    bytes: gzip,
    precompressed: hasGz,
  });
}
if (!local) {
  desktop();
  mobile();
}
for (const row of rows) {
  const previous = baseline.find((item) => item.label === row.label);
  if (row.bytes !== null && typeof previous?.bytes === 'number' && previous.bytes > 0) {
    row.baselineBytes = previous.bytes;
    row.deltaBytes = row.bytes - previous.bytes;
    row.deltaMiB = mib(row.deltaBytes);
    row.deltaPercent = +((row.deltaBytes / previous.bytes) * 100).toFixed(2);
  }
}
console.table(
  rows.map(({ label, MiB, limit, status, deltaMiB, deltaPercent }) => ({
    label,
    MiB,
    limit,
    status,
    ...(baselineFile ? { deltaMiB, deltaPercent } : {}),
  })),
);
for (const row of rows) if (row.reason) console.warn(row.label, row.reason);
report('size', 'production, logical bytes', rows);
if (rows.some((x) => ['over', 'missing', 'stale'].includes(x.status))) process.exitCode = 1;
