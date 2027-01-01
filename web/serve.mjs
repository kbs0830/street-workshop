// Loopback-only static server for the two pages. TypeScript is served with its types
// stripped by Node, so there is no build step. Usage: node web/serve.mjs [port]
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript',
  '.ts': 'text/javascript',
  '.wasm': 'application/wasm',
};
const route = /^\/(?:((?:index|lab)\.html|(?:style|lab)\.css|(?:app|lab)\.ts|src\/[a-z]+\.ts)|glue\/custom\/(wasm_custom(?:_bg\.wasm|\.js)))$/;

export function createStreetServer(onRequest = () => {}) {
  return createServer(async (req, res) => {
    onRequest(req);
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/favicon.ico') return res.writeHead(204).end();
    const match = route.exec(path === '/' ? '/index.html' : path);
    if (!match) return res.writeHead(404).end();
    const [, page, glue] = match;
    const url = new URL(page ?? `../target/glue/custom/${glue}`, import.meta.url);
    try {
      const body = await readFile(url);
      const ext = extname(url.pathname);
      res.writeHead(200, { 'content-type': types[ext], 'referrer-policy': 'no-referrer' });
      res.end(ext === '.ts' ? stripTypeScriptTypes(body.toString()) : body);
    } catch {
      res.writeHead(404).end();
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const server = createStreetServer().listen(Number(process.argv[2] ?? 0), '127.0.0.1', () =>
    console.log(`http://127.0.0.1:${server.address().port}/`),
  );
}
