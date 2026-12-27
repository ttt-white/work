import { sourceDigest } from './fingerprint.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';

export const MiB = 2 ** 20;
export const mib = (bytes) => +(bytes / MiB).toFixed(3);
export const option = (key, fallback) =>
  process.argv.find((arg) => arg.startsWith('--' + key + '='))?.slice(key.length + 3) ?? fallback;
export function samples(defaultCount) {
  const count = Number(option('samples', defaultCount));
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid --samples');
  return count;
}
export function stats(values) {
  if (!values.length || !values.every(Number.isFinite)) throw new Error('Missing samples');
  const sorted = [...values].sort((a, b) => a - b);
  const p = (q) => +sorted[Math.ceil(q * sorted.length) - 1].toFixed(2);
  return { samples: values.length, p50: p(0.5), p95: p(0.95), max: p(1) };
}
function git(root, ...args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}
export function report(name, mode, results, root = '.') {
  if (!/^[a-z0-9_-]+$/i.test(name)) throw new Error('Invalid report name');
  const dirty = git(root, 'status', '--porcelain');
  const data = {
    generatedAt: new Date().toISOString(),
    revision: git(root, 'rev-parse', 'HEAD') ?? process.env.WORK_REVISION ?? null,
    source: sourceDigest(root),
    dirty: dirty === null ? null : !!dirty,
    mode,
    os: platform(),
    arch: arch(),
    release: release(),
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    ramMiB: mib(totalmem()),
    node: process.version,
    results,
  };
  mkdirSync('reports', { recursive: true });
  const file = 'reports/' + name + '.json';
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  console.log(file);
}
export function initialFiles(manifest) {
  const files = new Set();
  const visit = (key) => {
    const entry = manifest[key];
    if (!entry) throw new Error('Missing entry ' + key);
    if (files.has(entry.file)) return;
    files.add(entry.file);
    for (const dep of entry.imports ?? []) visit(dep);
  };
  visit('index.html');
  return [...files];
}
