// Writes the site for a static host: the same files serve.mjs answers with, plus `_headers`.
// Usage: node web/build.mjs [directory]   (default: web/dist)
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { siteFile, sitePaths } from './site.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(here, 'dist'));
const paths = await sitePaths();
for (const path of paths) {
  const target = join(out, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, (await siteFile(path)).body);
}
await copyFile(join(here, '_headers'), join(out, '_headers'));
console.log(`${paths.length + 1} files in ${out}`);
