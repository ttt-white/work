import { Database, File, FileArchive, FileAxis3D, FileBox, FileBraces, FileChartColumn, FileCode, FileCog, FileDiff, FileImage, FileJson, FileKey, FileLock, FileMusic, FileSliders, FileSpreadsheet, FileTerminal, FileText, FileType, FileVideo, type LucideIcon } from 'lucide-react';

function iconMap(groups: [LucideIcon,string][]) {
  const map=new Map<string,LucideIcon>();
  for(const [icon,keys] of groups) for(const key of keys.split(' ')) map.set(key,icon);
  return map;
}

const extensions = iconMap([
  [Database, 'db duckdb prisma sqlite sqlite3 sql'],
  [FileArchive, '7z br bz2 dmg gz iso rar tar tar.bz2 tar.gz tar.xz tbz2 tgz txz xz zip'],
  [FileAxis3D, 'blend fbx glb gltf obj stl'],
  [FileBraces, 'gql graphql proto'],
  [FileChartColumn, 'ipynb mmd ppt pptx'],
  [FileCode, 'astro c cc cjs clj cpp cs cts cxx dart erl ex exs fs fsx go h hpp hrl hs htm html java js jsx kt kts lua mjs mts nim php pl pm py r rb rs scala sol svelte swift ts tsx vb vue xhtml xml zig'],
  [FileCog, 'gradle'],
  [FileDiff, 'diff patch'],
  [FileImage, 'ai avif bmp eps gif heic ico jpeg jpg png psd svg tif tiff webp'],
  [FileJson, 'json json5 jsonc'],
  [FileKey, 'asc cer crt gpg key pem pub'],
  [FileLock, 'lock p12 pfx'],
  [FileMusic, 'aac flac m4a mp3 ogg opus wav'],
  [FileSliders, 'cfg conf hcl ini properties tf tfvars toml yaml yml'],
  [FileSpreadsheet, 'csv ods tsv xls xlsx'],
  [FileTerminal, 'bash bat cmd fish nu ps1 sh zsh'],
  [FileText, 'adoc doc docx log md mdx pdf qmd rmarkdown rmd rst rtf tex txt'],
  [FileType, 'css eot less otf sass scss ttf woff woff2'],
  [FileVideo, 'avi m4v mkv mov mp4 mpeg mpg webm'],
]);
const names = iconMap([
  [FileBox, 'bun.lock bun.lockb cargo.lock cargo.toml composer.json composer.lock gemfile go.mod go.sum package-lock.json package.json pipfile pnpm-lock.yaml pnpm-workspace.yaml poetry.lock pom.xml pyproject.toml requirements-dev.txt requirements.txt yarn.lock'],
  [FileCog, 'cmakelists.txt dockerfile meson.build settings.gradle settings.gradle.kts'],
  [FileJson, '.eslintrc.json .prettierrc.json'],
  [FileKey, 'codeowners copying license notice'],
  [FileLock, 'security security.md'],
  [FileSliders, '.babelrc .dockerignore .editorconfig .eslintrc .eslintrc.cjs .eslintrc.js .eslintrc.yaml .eslintrc.yml .gitattributes .gitignore .npmrc .prettierrc .prettierrc.yaml .prettierrc.yml components.json postcss.config.cjs postcss.config.js postcss.config.mjs postcss.config.ts tailwind.config.cjs tailwind.config.js tailwind.config.mjs tailwind.config.ts tsconfig.json vite.config.js vite.config.mjs vite.config.ts vitest.config.js vitest.config.mjs vitest.config.ts'],
  [FileTerminal, 'makefile'],
  [FileText, 'agents.md authors changelog changelog.md contributing contributing.md readme readme.md todo'],
]);

export function workspaceFileIcon(path: string):LucideIcon {
  const name=path.slice(Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'))+1).toLowerCase();
  const exact=names.get(name);
  if(exact)return exact;
  if(name==='.env' || name.startsWith('.env.'))return FileLock;
  if(name.startsWith('dockerfile.'))return FileCog;
  if(name.startsWith('makefile.'))return FileTerminal;
  const dot=name.lastIndexOf('.');
  return dot>0 ? extensions.get(name.slice(dot+1)) ?? File : File;
}
