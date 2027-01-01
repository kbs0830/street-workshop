// Loopback-only static server for the WebRTC check. Usage: node web/serve.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const route = /^\/(?:(index\.html|peer\.js)|glue\/(loro|automerge|custom)\/(wasm_(?:loro|automerge|custom)(?:_bg\.wasm|\.js)))$/;

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const match = route.exec(path === '/' ? '/index.html' : path);
  if (!match) return res.writeHead(404).end();
  const [, page, lib, file] = match;
  const url = new URL(page ?? `../target/glue/${lib}/${file}`, import.meta.url);
  try {
    res.writeHead(200, { 'content-type': types[extname(url.pathname)] }).end(await readFile(url));
  } catch {
    res.writeHead(404).end();
  }
}).listen(Number(process.argv[2] ?? 4173), '127.0.0.1');
