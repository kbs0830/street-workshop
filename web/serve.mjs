// Loopback-only static server, with the headers of a deployed site (`_headers`). TypeScript is
// served with its types stripped by Node, so there is no build step.
// Usage: node web/serve.mjs [port]
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { siteFile, siteHeaders, sitePaths } from './site.mjs';

export function createStreetServer(onRequest = () => {}) {
  return createServer(async (req, res) => {
    onRequest(req);
    try {
      for (const [name, value] of await siteHeaders()) res.setHeader(name, value);
      const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
      if (path === 'favicon.ico') return res.writeHead(204).end();
      if (!(await sitePaths()).includes(path)) return res.writeHead(404).end();
      const { type, body } = await siteFile(path);
      res.writeHead(200, { 'content-type': type }).end(body);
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
