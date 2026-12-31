import { digest, sourceDigest, treeDigest } from './fingerprint.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sdkArchiveFiles } from '../build/sdk-archive.mjs';

export { digest };
export const proofPath = (out, target) => join(out, '.work-build', target + '.json');

function receipt(out, target, data) {
  const file = proofPath(out, target);
  mkdirSync(join(out, '.work-build'), { recursive: true });
  const temporary = file + '.' + process.pid;
  try {
    writeFileSync(temporary, JSON.stringify({ target, ...data }, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
function load(out, target) {
  const file = proofPath(out, target);
  try {
    const proof = JSON.parse(readFileSync(file, 'utf8'));
    if (proof.target === target) return proof;
  } catch {
    /* Missing or invalid receipts cannot certify a release. */
  }
}
// Deployment compression is a separate step. The size gate also inflates and
// compares every compressed mobile file to its original.
const tree = (dir, target) => treeDigest(dir, (name) => target !== 'mobile' || !/[.](gz|br)$/.test(name));
export function recordTree(out, target, dir) {
  receipt(out, target, { source: sourceDigest(), tree: tree(dir, target) });
}
export function verifyTree(out, target, dir, source) {
  const proof = load(out, target);
  if (!proof) return 'missing build receipt';
  if (proof.source !== source || proof.tree !== tree(dir, target)) return 'source or asset tree changed';
}
export function recordCLI(target, path, source) {
  receipt('build', 'cli-' + target, { source, binary: digest(path) });
}
export function verifyCLI(target, path, source) {
  const proof = load('build', 'cli-' + target);
  if (!proof) return 'missing CLI build receipt';
  if (proof.source !== source || proof.binary !== digest(path)) return 'source or CLI changed';
}

// Keep receipts outside distributable directories. A DMG/installer left by
// an earlier build must not count towards the new frontend's size budget.
export function recordArtifacts(out, targets, skipDMG, skipInstaller, archiveSDK = false) {
  const source = sourceDigest();
  const frontend = digest('build/frontend.zip');
  const manifest = digest('dist/.vite/manifest.json');
  const sdk = archiveSDK ? JSON.parse(readFileSync(sdkArchiveFiles[1], 'utf8')) : null;
  if (sdk && sdk.Archive !== digest(sdkArchiveFiles[0])) throw Error('SDK archive does not match its source receipt');
  for (const platform of targets) {
    if (!/^(darwin|windows|linux)\/(amd64|arm64|universal)$/.test(platform)) continue;
    const target = platform.replace('/', '-');
    const dir = join(out, target);
    const mac = platform.startsWith('darwin/');
    const win = platform.startsWith('windows/');
    const zip = mac ? 'Work.app/Contents/Resources/frontend.zip' : 'frontend.zip';
    const exe = mac ? 'Work.app/Contents/MacOS/Work' : win ? 'Work.exe' : 'work';
    const cli = mac ? 'Work.app/Contents/Resources/bin/work' : win ? 'bin/work.exe' : 'bin/work';
    if (digest(join(dir, zip)) !== frontend) throw Error('Packaged frontend mismatch in ' + dir);
    const files = [exe, cli];
    if (win) files.push('Sqlitecore.dll');
    if ((mac && !skipDMG) || (win && !skipInstaller)) {
      const installers = readdirSync(dir).filter((name) => (mac ? name.endsWith('.dmg') : /^work-setup-.*\.exe$/.test(name)));
      // More than one version is ambiguous. Require a clean output directory
      // in release checks, and never remove any previous installer here.
      if (installers.length === 1) files.push(installers[0]);
    }
    receipt(out, target, {
      source,
      frontend,
      manifest,
      sdk,
      files: Object.fromEntries(files.map((name) => [name, digest(join(dir, name))])),
    });
  }
}

export function verifyArtifact(out, target, frontend, manifest, installer, source = sourceDigest()) {
  const proof = load(out, target);
  if (!proof) return 'missing build receipt';
  if (proof.source !== source || proof.frontend !== frontend || proof.manifest !== manifest)
    return 'different source, frontend or Vite manifest';
  if (proof.sdk) {
    try {
      const sdk = JSON.parse(readFileSync(sdkArchiveFiles[1], 'utf8'));
      if (sdk.Input !== proof.sdk.Input || sdk.Archive !== proof.sdk.Archive || digest(sdkArchiveFiles[0]) !== sdk.Archive)
        return 'different SDK source receipt or archive';
    } catch {
      return 'missing SDK source receipt or archive';
    }
  }
  const dir = join(out, target);
  const mac = target.startsWith('darwin-');
  const win = target.startsWith('windows-');
  const zip = join(dir, mac ? 'Work.app/Contents/Resources/frontend.zip' : 'frontend.zip');
  if (!existsSync(zip) || digest(zip) !== frontend) return 'different packaged frontend';
  const names = [
    mac ? 'Work.app/Contents/MacOS/Work' : win ? 'Work.exe' : 'work',
    mac ? 'Work.app/Contents/Resources/bin/work' : win ? 'bin/work.exe' : 'bin/work',
  ];
  if (win) names.push('Sqlitecore.dll');
  if (installer) names.push(installer);
  for (const name of names) {
    const path = join(dir, name);
    if (!existsSync(path) || proof.files?.[name] !== digest(path)) return 'different or missing ' + name;
  }
}
