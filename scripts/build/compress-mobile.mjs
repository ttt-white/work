import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const dir = new URL('../../build/mobile/site/assets/', import.meta.url);
for (const file of readdirSync(dir)) {
  if (!/\.(wasm|js|css)$/.test(file)) continue;
  const bytes = readFileSync(new URL(file, dir));
  const br = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
  const gzip = gzipSync(bytes, { level: 9 });
  writeFileSync(new URL(file + '.br', dir), br);
  writeFileSync(new URL(file + '.gz', dir), gzip);
  console.log(file, { bytes: bytes.length, brotli: br.length, gzip: gzip.length });
}
