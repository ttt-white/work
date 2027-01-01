import { defineConfig } from 'mygo-cli';
import metadata from './package.json' with { type: 'json' };
import updates from './scripts/release/updates.json' with { type: 'json' };

const embed = process.env.WORK_EMBED_FRONTEND === '1';

export default defineConfig(({ command }) => ({
  name: 'Work',
  slug: 'work',
  identifier: 'com.ttjl.work',
  version: metadata.version,
  updates,
  // AppKit selects the language of system panels before the Go app starts.
  macos: {
    // Sign before MyGo snapshots Work.app for the DMG and automatic updates.
    signCommand:
      command === 'build' && process.env.WORK_MACOS_SIGN === '1' ? 'node scripts/release/macos-sign.mjs %1' : undefined,
    infoPlist: {
      // CFBundleName labels the menu bar. Keep the display name MyGo uses for its data directory.
      CFBundleName: command === 'dev' ? 'Work（开发版）' : 'Work',
      CFBundleDevelopmentRegion: 'zh-Hans',
      CFBundleLocalizations: ['zh-Hans'],
    },
  },
  // `mygo dev` runs devCommand and loads devUrl; `mygo build` runs
  // buildCommand once for every platform in the release.
  devUrl: 'http://localhost:9000',
  devCommand: 'pnpm dev:web',
  buildCommand: 'pnpm build:resources',
  frontendDist: embed ? 'dist' : undefined,
  // Platform directories are flattened by MyGo. The Windows installer can
  // compress the UI together with the binaries, then restore the normal ZIP.
  // The native updater reads icon.png from the deployed resources.
  resourcesExclude: [
    '*/icon.go',
    // The menu bar template is embedded in the Go binary by resources/icon.go.
    'tray.png',
    ...(command === 'build' && !embed ? [] : ['*/frontend.zip']),
    // Optional testing runtimes are distributed separately from the application.
    '**/work-testing',
    // Older checkouts can still have generated CLI binaries under resources/.
    '*/bin/chat',
    '*/bin/chat.exe',
  ],
  windows: {
    installerInclude:
      process.env.WORK_WINDOWS_STORED === '1' && !embed
        ? 'scripts/build/frontend-installer.nsh'
        : 'scripts/build/windows-runtime.nsh',
  },
  bindings: 'src/mygo.ts',
  out: 'build',
}));
