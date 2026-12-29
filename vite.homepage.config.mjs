import { renderPlatforms } from './homepage/platforms.mjs';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { assets, releases, sdk, stable, version } from './scripts/release/catalog.mjs';
import { releaseSection } from './scripts/release/changelog.mjs';

function publishedLinks() {
  // Local previews use the checkout. Pages uses the latest published release,
  // even when main already contains a version bump for the next one.
  const source = process.env.WORK_SITE_RELEASE;
  const published = source ? JSON.parse(readFileSync(source, 'utf8')) : undefined;
  const localVersion = stable.test(version) ? version : undefined;
  const v = published === undefined ? localVersion : published?.tag_name?.replace(/^v/, '');
  if (v && !stable.test(v)) throw Error('Unsupported release tag');
  if (published && (!v || published.draft || published.prerelease)) throw Error('Expected a published stable release');
  const uploaded = published?.assets.map((file) => file.name);
  const sdkVersion = uploaded?.find((name) => /^work-plugin-\d+\.\d+\.\d+\.zip$/.test(name))?.slice(12, -4) ?? sdk.version;
  // Preview builds link to Releases until a stable asset catalog is supplied.
  const files = assets(v ?? version.split('-')[0], sdkVersion);
  const url = (name) => {
    if (!v) return releases;
    if (uploaded && !uploaded.includes(name)) throw Error('Missing download: ' + name);
    return releases + '/download/v' + v + '/' + name;
  };
  const result = {
    label: v ? 'Work ' + v + ' 已发布' : published === undefined ? 'Work ' + version + ' 开发预览' : '关注首次发布',
    version: v ? 'v' + v : published === undefined ? '开发预览' : '即将发布',
    sdkVersion: 'v' + sdkVersion,
    release: v ? releases + '/tag/v' + v : releases,
    releases,
    plugin: url(files.plugin),
    relay: url(files.relay),
    sums: url(files.sums),
    installer: url('install.sh'),
    date: v ? (releaseSection(readFileSync('CHANGELOG.md', 'utf8'), v)?.date ?? published?.published_at?.slice(0, 10) ?? '') : '',
  };
  for (const kind of ['desktop', 'cli'])
    for (const [platform, name] of Object.entries(files[kind])) result[kind + '.' + platform] = url(name);
  return { ...result, platforms: renderPlatforms(result) };
}

export default defineConfig({
  root: resolve('homepage'),
  base: './',
  cacheDir: resolve('node_modules/.vite/homepage'),
  plugins: [
    tailwindcss(),
    {
      name: 'work-release-links',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          const links = publishedLinks();
          return html.replace(/\{\{([\w.-]+)\}\}/g, (_, key) => {
            if (!Object.hasOwn(links, key)) throw Error('Unknown download: ' + key);
            return links[key];
          });
        },
      },
    },
  ],
  build: { outDir: resolve('build/homepage'), emptyOutDir: true },
  server: { host: '127.0.0.1', port: 9173 },
});
