// The files of the web site, as they are served. serve.mjs answers requests with them and
// build.mjs writes them to a directory, so what the tests see is what gets deployed.
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};
const PLAIN = ['index.html', 'lab.html', 'style.css', 'lab.css', 'llms.txt', '.well-known/security.txt'];
const GLUE = ['glue/custom/wasm_custom.js', 'glue/custom/wasm_custom_bg.wasm'];

/** Every path of the site, without the leading slash. */
export async function sitePaths() {
  const sources = (await readdir(new URL('src/', import.meta.url))).map((name) => `src/${name}`);
  return [...PLAIN, ...['app.ts', 'lab.ts', ...sources].map((name) => name.replace(/\.ts$/, '.js')), ...GLUE];
}

/** One file of `sitePaths`. A `.js` is its `.ts` without the types; there is no bundling. */
export async function siteFile(path) {
  const type = TYPES[extname(path)];
  if (GLUE.includes(path)) return { type, body: await readFile(new URL(`../target/${path}`, import.meta.url)) };
  if (extname(path) !== '.js') return { type, body: await readFile(new URL(path, import.meta.url)) };
  const source = await readFile(new URL(path.replace(/\.js$/, '.ts'), import.meta.url), 'utf8');
  const code = stripTypeScriptTypes(source).replace(/(\bfrom '\.[^']*)\.ts'/g, "$1.js'");
  return { type, body: Buffer.from(code) };
}

/** The `/*` block of `_headers`, as [name, value] pairs. */
export async function siteHeaders() {
  const lines = (await readFile(new URL('_headers', import.meta.url), 'utf8')).split(/\r?\n/);
  const start = lines.indexOf('/*');
  const end = lines.findIndex((line, i) => i > start && !line.startsWith('  '));
  return lines.slice(start + 1, end).map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  });
}
