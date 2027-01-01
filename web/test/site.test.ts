import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStreetServer } from '../serve.mjs';

const web = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, web), 'utf8');
const server = createStreetServer();
let origin = '';
let dist = '';
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dist = mkdtempSync(join(tmpdir(), 'street-dist-'));
  execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', web)), dist]);
});
after(() => {
  server.close();
  rmSync(dist, { recursive: true, force: true });
});

/** Read here on its own, not with the parser the server uses. */
function published(): Map<string, string> {
  const block = /^\/\*\r?\n((?:  .+(?:\r?\n|$))+)/m.exec(readFileSync(join(dist, '_headers'), 'utf8'))![1]!;
  return new Map(block.trim().split(/\r?\n/).map((line) => /^\s*([\w-]+): (.+)$/.exec(line)!.slice(1, 3) as [string, string]));
}

test('the server sends exactly the headers in _headers, on every kind of answer', async () => {
  const expected = published();
  assert.equal(expected.size, 7);
  const own = ['connection', 'date', 'keep-alive', 'transfer-encoding', 'content-type', 'content-length'];
  for (const path of ['', 'index.html', 'lab.html', 'app.js', 'src/qr.js', 'style.css', 'glue/custom/wasm_custom_bg.wasm', 'llms.txt', 'nothing-here']) {
    const answer = await fetch(`${origin}/${path}`);
    assert.equal(answer.status, path === 'nothing-here' ? 404 : 200, path);
    for (const [name, value] of expected) assert.equal(answer.headers.get(name), value, `${path} ${name}`);
    const extra = [...answer.headers.keys()].filter((k) => !own.includes(k) && ![...expected.keys()].some((n) => n.toLowerCase() === k));
    assert.deepEqual(extra, [], path);
  }
});

test('the policy allows no inline or foreign script, and the pages repeat it for hosts without headers', () => {
  const headers = published();
  const policy = headers.get('Content-Security-Policy')!;
  const directives = new Map(policy.split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1).join(' ')]));
  assert.equal(directives.get('default-src'), "'none'");
  assert.equal(directives.get('script-src'), "'self' 'wasm-unsafe-eval'");
  assert.equal(directives.get('frame-ancestors'), "'none'");
  assert.ok(!/unsafe-inline|'unsafe-eval'|\*|https?:/.test(policy));
  assert.match(headers.get('Content-Security-Policy-Report-Only')!, /require-trusted-types-for 'script'/);
  assert.equal(headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  for (const page of ['index.html', 'lab.html']) {
    const html = read(page);
    const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
    // A page cannot set frame-ancestors for itself.
    assert.equal(`${meta}; frame-ancestors 'none'`, policy, page);
    assert.ok(!/<script(?![^>]* src=)|<style|\sstyle=|\son\w+=/i.test(html), page);
  }
});

test('the built site is what the server serves, and every import in it exists', async () => {
  const files = (readdirSync(dist, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dist.length + 1).replaceAll('\\', '/'));
  assert.ok(files.includes('.well-known/security.txt') && files.includes('glue/custom/wasm_custom_bg.wasm'));
  for (const file of files.filter((f) => f !== '_headers')) {
    const body = readFileSync(join(dist, file));
    const answer = await fetch(`${origin}/${file}`);
    assert.ok(body.equals(Buffer.from(await answer.arrayBuffer())), file);
    if (!file.endsWith('.js') || file.startsWith('glue/')) continue;
    for (const [, target] of body.toString().matchAll(/\bfrom '([^']+)'/g)) {
      const path = new URL(target!, `http://x/${file}`).pathname.slice(1);
      assert.ok(files.includes(path), `${file} imports ${target}`);
    }
  }
});

test('security.txt has a private contact and has not expired', () => {
  const text = read('.well-known/security.txt');
  assert.match(text, /^Contact: https:\/\/github\.com\/kbs0830\/street-workshop\/security\/advisories\/new$/m);
  assert.ok(!text.includes('@'), 'no mail address');
  const left = Date.parse(/^Expires: (.+)$/m.exec(text)![1]!) - Date.now();
  assert.ok(left > 0, 'Expires has passed: check the contact and set a new date');
  assert.ok(left < 366 * 86_400_000, 'RFC 9116 recommends less than a year');
});
