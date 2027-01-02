// Real-browser checks of the sync engine, on its test page (lab.html), and the save latency measurement. Needs the built glue, a Chrome
// and a Playwright that are already on the machine; nothing is installed:
//   PLAYWRIGHT_DIR=<.../node_modules/playwright> CHROME_PATH=<chrome> node web/e2e/run.mjs
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStreetServer } from '../serve.mjs';
import { connectionReport, traceConnections, visit, watchServer } from './diagnose.mjs';

const { PLAYWRIGHT_DIR, CHROME_PATH } = process.env;
assert.ok(PLAYWRIGHT_DIR && CHROME_PATH, 'set PLAYWRIGHT_DIR and CHROME_PATH');
const { chromium } = await import(pathToFileURL(join(PLAYWRIGHT_DIR, 'index.mjs')).href);

const requests = [];
const server = createStreetServer((req) => requests.push(`${req.url} ${JSON.stringify(req.headers)}`));
const watch = watchServer(server);
const loads = [];
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
// A real profile on disk: an off-the-record context would keep IndexedDB in memory.
const profile = await mkdtemp(join(tmpdir(), 'street-e2e-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: CHROME_PATH,
  acceptDownloads: true,
});
context.setDefaultTimeout(8000);

const consoleLines = [];
const problems = [];
context.on('page', (page) => {
  page.on('console', (m) => {
    consoleLines.push(m.text());
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(String(e)));
});

// Report-only policies included: they block nothing, so nothing else would show a violation.
await context.addInitScript(() =>
  addEventListener('securitypolicyviolation', (e) => console.error(`CSP ${e.disposition}: ${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)),
);

await context.addInitScript(traceConnections);

const results = [];
async function check(name, body) {
  const before = new Set(context.pages());
  const length = a && (await blocks(a)).length;
  try {
    await body();
    results.push(`ok    ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name}: ${String(error.message).trim().replace(/\n+/g, '\n        ')}\n${await connectionReport(context)}`);
    await recover(before, length).catch((e) => results.push(`        not recovered: ${e.message.split('\n')[0]}`));
    process.exitCode = 1;
  }
}

/** After a failure: only `a` and `b`, connected and equal, without blocks the check added. */
async function recover(before, length) {
  for (const page of context.pages()) if (!before.has(page)) await page.close();
  if (!a || !b) return;
  if ((await a.locator('#toggle').textContent()) !== '重新連線') await click(a, 'toggle');
  await peers(b, 0);
  await click(a, 'toggle');
  await peers(a, 1);
  await converged(a, b);
  while ((await blocks(a)).length > length) {
    const now = (await blocks(a)).length;
    await select(a, now - 1);
    await click(a, 'delete');
    await until('the extra block to go', async () => (await blocks(a)).length < now);
  }
  await converged(a, b);
}

const state = (page, value) => page.waitForSelector(`body[data-state="${value}"]`);
const peers = (page, n) => page.waitForSelector(`body[data-peers="${n}"]`);
const saved = (page) => page.waitForSelector('body[data-saved="yes"]');
// The page draws one task after an edit; wait for that before reading it.
const drawn = (page) => page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
const click = async (page, id) => {
  await page.click(`#${id}`);
  await drawn(page);
};
const select = (page, i) => page.locator('#segments button').nth(i).click();
const blocks = (page) => page.locator('#segments button').allTextContents();
// Absent while the page is drawing a change, or only a new connection: wait for the next one.
const hashOf = async (page) => (await page.waitForFunction(() => document.body.dataset.hash, null, { polling: 20 })).jsonValue();
const text = (page, id) => page.locator(`#${id}`).textContent();

async function until(what, body, ms = 6000) {
  const end = Date.now() + ms;
  while (!(await body())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}
const converged = (a, b) =>
  until('equal hashes', async () => {
    const [x, y] = [await hashOf(a), await hashOf(b)];
    return x === y;
  });
const shows = (page, list) =>
  until(`blocks ${list}`, async () => (await blocks(page)).join() === list.join());

async function tab(query, hash = '', value = 'ready') {
  const page = await context.newPage();
  await visit(page, `${origin}/lab.html?${query}${hash}`, watch, loads);
  await state(page, value);
  return page;
}
const hashPart = (page) => new URL(page.url()).hash;
const keyText = (hash) => hash.split('key=')[1];
/** Same room, a different key. */
const wrongKey = (hash) => hash.replace(/key=./, (m) => (m.endsWith('A') ? 'key=B' : 'key=A'));

/** Every byte of one database, as arrays. */
const dump = (page, name) =>
  page.evaluate(async (name) => {
    const ask = (r) => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = no)));
    const db = await ask(indexedDB.open(name));
    const out = {};
    for (const store of db.objectStoreNames) {
      const records = await ask(db.transaction(store).objectStore(store).getAll());
      out[store] = records.map((r) => ({ ...r, data: Array.from(r.data) }));
    }
    db.close();
    return out;
  }, name);

const START = ['人行道 200', '車道 300', '人行道 200'];
const roomKeys = [];
let a;
let b;
let link;

try {
  a = await tab('device=a&historyMs=100');
  link = hashPart(a);
  roomKeys.push(keyText(link));
  b = await tab('device=b', link);

  await check('a newcomer receives the document', async () => {
    await peers(a, 1);
    await peers(b, 1);
    await shows(b, START);
    await converged(a, b);
  });

  await check('simultaneous edits converge', async () => {
    await Promise.all([click(a, 'add-car'), click(b, 'add-walk')]);
    await converged(a, b);
    assert.equal((await blocks(a)).length, 5);
  });

  await check('offline edits on both sides converge after reconnecting', async () => {
    await click(a, 'toggle');
    await peers(b, 0);
    await select(a, 2);
    assert.equal((await blocks(a))[2], '車道 300');
    await click(a, 'wider');
    await a.fill('#note', 'A 的備註');
    await click(a, 'add-note');
    await select(b, 0);
    await click(b, 'delete');
    await click(b, 'add-car');
    await b.fill('#note', 'B 的備註');
    await click(b, 'add-note');
    assert.notEqual(await hashOf(a), await hashOf(b));
    await click(a, 'toggle');
    await peers(a, 1);
    await converged(a, b);
    for (const page of [a, b]) {
      const view = await text(page, 'view');
      assert.ok(view.includes('A 的備註') && view.includes('B 的備註') && view.includes(' 1 350'));
    }
  });

  await check('a reload keeps the document, without any other tab', async () => {
    await saved(a);
    const before = await hashOf(a);
    await click(a, 'toggle');
    await a.reload();
    await state(a, 'ready');
    await until('same document', async () => (await hashOf(a)) === before);
  });

  await check('a tab closed right after an edit reopens with a whole document', async () => {
    const c = await tab('device=c', link);
    await converged(a, c);
    await saved(c);
    const before = (await blocks(c)).length;
    await click(c, 'toggle');
    await click(c, 'add-car');
    await c.close({ runBeforeUnload: false });
    const again = await tab('device=c', link);
    assert.ok([before, before + 1].includes((await blocks(again)).length));
    await again.close();
  });

  // Tab `a` cannot open new connections here, so only `b` hears from the third tab.
  await check('an edit that reached only one tab spreads after its author has left', async () => {
    await peers(a, 1);
    await converged(a, b);
    await a.evaluate(() => {
      globalThis.kept = RTCPeerConnection;
      globalThis.RTCPeerConnection = class {
        constructor() {
          throw new Error('no new connections');
        }
      };
    });
    try {
      const d = await tab('device=d', link);
      await peers(d, 1);
      await converged(b, d);
      const before = (await blocks(b)).length;
      await click(d, 'add-car');
      await until('the block on B', async () => (await blocks(b)).length === before + 1);
      await d.close();
      await peers(b, 1);
      await converged(a, b);
      assert.equal((await blocks(a)).length, before + 1);
      // Leave room in the street for the checks that widen a lane.
      await select(b, before);
      await click(b, 'delete');
      await until('the block to go on A', async () => (await blocks(a)).length === before);
    } finally {
      await a.evaluate(() => void (globalThis.RTCPeerConnection = globalThis.kept));
    }
  });

  // Whatever the new tab sends after its first hello is lost for two seconds.
  await check('a handshake that lost its messages is tried again', async () => {
    const e = await context.newPage();
    await e.addInitScript(() => {
      const post = BroadcastChannel.prototype.postMessage;
      let first;
      globalThis.lost = 0;
      BroadcastChannel.prototype.postMessage = function (data) {
        const now = performance.now();
        if (first === undefined || now > first + 2000) {
          first ??= now;
          return post.call(this, data);
        }
        globalThis.lost += 1;
      };
    });
    await visit(e, `${origin}/lab.html?device=e${link}`, watch, loads);
    await until('lost messages', () => e.evaluate(() => globalThis.lost > 0));
    await peers(e, 2);
    await converged(a, e);
    await e.close();
    await peers(a, 1);
    await peers(b, 1);
  });

  // Seen on a runner in 7 of 150 rooms: one side never got past setLocalDescription and told nobody.
  // The id decides who offers, so a low and a high one put the new tab on either side.
  for (const [role, byte] of [['offers', 0], ['answers', 255]]) {
    await check(`a handshake the browser refuses once is tried again by the side that ${role}`, async () => {
      const e = await context.newPage();
      await e.addInitScript((byte) => {
        const random = Crypto.prototype.getRandomValues;
        Crypto.prototype.getRandomValues = function (into) {
          return into instanceof Uint8Array && into.length === 8 ? into.fill(byte) : random.call(this, into);
        };
        const native = RTCPeerConnection.prototype.setLocalDescription;
        globalThis.refused = 0;
        RTCPeerConnection.prototype.setLocalDescription = async function (...given) {
          if (globalThis.refused) return native.apply(this, given);
          globalThis.refused += 1;
          throw new DOMException('refused by the test', 'OperationError');
        };
      }, byte);
      await visit(e, `${origin}/lab.html?device=e${link}`, watch, loads);
      await peers(e, 2);
      assert.equal(await e.evaluate(() => globalThis.refused), 1);
      await converged(a, e);
      await e.close();
      await peers(a, 1);
      await peers(b, 1);
    });
  }

  await check('a wrong key opens nothing and leaves the saved copy alone', async () => {
    const onDisk = async () => JSON.stringify(await dump(a, 'street-workshop-a'));
    // What the tab before this check added may still be on its way.
    await peers(a, 1);
    await converged(a, b);
    await saved(a);
    const record = await onDisk();
    const intruder = await tab('device=a', wrongKey(link), 'broken');
    assert.match(await text(intruder, 'fatal'), /金鑰不對/);
    assert.deepEqual(await blocks(intruder), []);
    const { rooms, log } = await dump(a, 'street-workshop-a');
    assert.deepEqual([rooms, log], [JSON.parse(record).rooms, JSON.parse(record).log]);
    await intruder.close();
    const stranger = await tab('device=x', wrongKey(link), 'waiting');
    const before = await hashOf(a);
    await click(a, 'toggle');
    await click(a, 'toggle');
    await until('a rejected packet', async () => /解不開/.test(await text(stranger, 'rejected')));
    await peers(stranger, 0);
    assert.equal(await hashOf(a), before);
    await stranger.close();
  });

  // Undo needs a history of this session, so both tabs start from the reloaded state.
  await check('undo leaves the other side’s newer edit (online and offline)', async () => {
    await peers(a, 1);
    await converged(a, b);
    const width = async (page) => (await blocks(page))[1];
    await select(a, 1);
    await select(b, 1);
    const start = await width(a);
    const plus = (n) => start.replace(/\d+$/, (w) => String(Number(w) + n));

    await click(a, 'wider');
    await converged(a, b);
    await click(b, 'wider');
    await converged(a, b);
    await click(a, 'undo');
    await converged(a, b);
    assert.equal(await width(a), plus(100));

    await click(a, 'wider');
    await converged(a, b);
    await click(a, 'toggle');
    await peers(b, 0);
    await click(b, 'wider');
    await click(a, 'undo');
    await until('A sees its own edit taken back', async () => (await width(a)) === plus(100));
    await click(a, 'toggle');
    await peers(a, 1);
    await converged(a, b);
    assert.equal(await width(a), plus(200), 'B’s edit survives');
  });

  await check('a deleted block comes back on undo, and redo removes it again', async () => {
    const before = await blocks(a);
    await select(a, 0);
    await click(a, 'delete');
    await until('the delete on B', async () => (await blocks(b)).length === before.length - 1);
    await click(a, 'undo');
    await shows(b, before);
    await click(a, 'redo');
    await until('the redo on B', async () => (await blocks(b)).length === before.length - 1);
    await click(a, 'undo');
    await shows(b, before);
  });

  await check('undoing an add keeps a block the other side edited offline', async () => {
    const before = (await blocks(a)).length;
    await click(a, 'add-car');
    await converged(a, b);
    await click(a, 'toggle');
    await peers(b, 0);
    await select(b, before);
    await click(b, 'wider');
    await click(a, 'undo');
    await until('the block to go on A', async () => (await blocks(a)).length === before);
    await click(a, 'toggle');
    await peers(a, 1);
    await converged(a, b);
    assert.equal((await blocks(a)).length, before + 1);
  });

  await check('cursors and selections appear, and leave with the connection', async () => {
    await a.mouse.move(1, 1);
    await a.bringToFront();
    await select(a, 1);
    await a.locator('#street').hover();
    await until('presence on b', async () => /參與者 #\d+：第 2 塊/.test(await text(b, 'people')));
    assert.ok((await b.locator('#cursors span').count()) >= 1);
    await click(a, 'toggle');
    await until('presence gone', async () => (await text(b, 'people')) === '');
    await click(a, 'toggle');
    await peers(a, 1);
  });

  await check('an encrypted export merges offline and is not readable as plain', async () => {
    await converged(a, b);
    await click(a, 'toggle');
    await peers(b, 0);
    await click(a, 'add-walk');
    const [download] = await Promise.all([a.waitForEvent('download'), click(a, 'export-sealed')]);
    const file = await readFile(await download.path());
    assert.equal(file.subarray(0, 4).toString(), 'SWE1');
    assert.ok(!file.includes('備註') && !file.includes('seg/'));
    await b.setInputFiles('#import', { name: 'street.swse', mimeType: 'application/octet-stream', buffer: file });
    await converged(a, b);
    const bad = Buffer.from(file);
    bad[bad.length - 1] ^= 1;
    const before = await hashOf(b);
    await b.setInputFiles('#import', { name: 'bad.swse', mimeType: 'application/octet-stream', buffer: bad });
    await until('the refusal', async () => /解不開/.test(await text(b, 'log')));
    assert.equal(await hashOf(b), before);
    await click(a, 'toggle');
    await peers(a, 1);
  });

  await check('the timeline keeps at most 30 snapshots and can show one', async () => {
    for (let i = 0; i < 34; i++) {
      await click(a, i % 2 ? 'add-walk' : 'undo');
      await saved(a);
      await a.waitForTimeout(110);
    }
    await until('history', async () => (await a.locator('#history button').count()) > 0);
    const count = (await dump(a, 'street-workshop-a')).history.length;
    assert.ok(count > 10 && count <= 30, `${count} snapshots`);
    await a.locator('#history button').last().click();
    await until('an old view', async () => (await text(a, 'past')).startsWith('total '));
  });

  // Simulated: the put throws what a full disk reports. A real quota was never exhausted.
  await check('a failed save (simulated quota error) is shown and the next one recovers', async () => {
    await saved(a);
    await a.evaluate(() => {
      const { add, put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.add = IDBObjectStore.prototype.put = () => {
        throw new DOMException('simulated', 'QuotaExceededError');
      };
      window.restoreWrites = () => Object.assign(IDBObjectStore.prototype, { add, put });
    });
    await click(a, 'add-car');
    await a.waitForSelector('#save-error:not([hidden])');
    assert.match(await text(a, 'save-error'), /空間不足/);
    assert.equal(await a.getAttribute('body', 'data-saved'), 'no');
    await a.evaluate(() => window.restoreWrites());
    await click(a, 'add-walk');
    await saved(a);
    await until('the banner to go', () => a.isHidden('#save-error'));
  });

  await check('two tabs sharing one storage do not overwrite each other', async () => {
    const one = await tab('device=d');
    const shared = hashPart(one);
    roomKeys.push(keyText(shared));
    await saved(one);
    const two = await tab('device=d', shared);
    await peers(one, 1);
    await click(one, 'toggle');
    await peers(two, 0);
    await click(one, 'add-car');
    await saved(one);
    await click(two, 'add-walk');
    await saved(two);
    await one.close();
    await two.close();
    const three = await tab('device=d', shared);
    assert.equal((await blocks(three)).length, START.length + 2);
    await three.close();
  });

  await check('a damaged save is reported, kept aside and replaced from a peer', async () => {
    await converged(a, b);
    await saved(a);
    await click(a, 'toggle');
    await a.evaluate(async () => {
      const ask = (r) => new Promise((ok) => (r.onsuccess = () => ok(r.result)));
      const db = await ask(indexedDB.open('street-workshop-a'));
      const [record] = await ask(db.transaction('rooms').objectStore('rooms').getAll());
      record.data[40] ^= 1;
      await ask(db.transaction('rooms', 'readwrite').objectStore('rooms').put(record));
      db.close();
    });
    const damaged = await dump(a, 'street-workshop-a');
    await a.reload();
    await state(a, 'broken');
    assert.deepEqual(await dump(a, 'street-workshop-a'), damaged);
    // This click reloads the page, so there is nothing to wait for being drawn.
    await a.click('#set-aside');
    await state(a, 'ready');
    await converged(a, b);
    assert.equal((await dump(a, 'street-workshop-a')).broken.length, 1 + damaged.log.length);
  });

  await check('the key is in no request, console line, page text or database', async () => {
    const pages = [JSON.stringify(requests), consoleLines.join('\n'), await a.content(), await b.content()];
    for (const name of ['street-workshop-a', 'street-workshop-b', 'street-workshop-d']) {
      const stores = await dump(b, name);
      for (const record of Object.values(stores).flat()) {
        pages.push(JSON.stringify({ ...record, data: undefined }), Buffer.from(record.data).toString('latin1'));
      }
    }
    for (const key of roomKeys) {
      const raw = Buffer.from(key, 'base64url').toString('latin1');
      for (const place of pages) assert.ok(!place.includes(key) && !place.includes(raw));
    }
    assert.ok(requests.length > 10);
    const stored = (await dump(b, 'street-workshop-b')).rooms[0].data;
    assert.ok(!Buffer.from(stored).includes('seg/'), 'the save is not plain text');
  });

  await check('a log longer than the limit is folded into the snapshot', async () => {
    const page = await tab('device=f');
    const disk = () => dump(page, 'street-workshop-f');
    await saved(page);
    const first = (await disk()).rooms[0].rev;
    for (let i = 0; i < 70; i++) {
      await click(page, i % 2 ? 'undo' : 'add-walk');
      await saved(page);
    }
    const { rooms, log } = await disk();
    assert.ok(rooms[0].rev > first && log.length < 64, `rev ${rooms[0].rev}, ${log.length} entries`);
    const before = await hashOf(page);
    await page.reload();
    await state(page, 'ready');
    await until('same document', async () => (await hashOf(page)) === before);
    await page.close();
  });

  await check('the new room button creates another room', async () => {
    const page = await tab('device=n', link);
    await page.click('#new-room');
    await page.waitForFunction((old) => location.hash !== old, link);
    await state(page, 'ready');
    assert.notEqual(hashPart(page), link);
    await shows(page, START);
    await page.close();
  });

  await check('no page errors, console errors or policy violations', async () => {
    assert.deepEqual(problems, []);
  });

  // ---- one edit until its IndexedDB transaction has committed ----
  await a.close();
  await b.close();
  const measure = (page, edits) =>
    page.evaluate(async (edits) => {
      performance.clearMeasures();
      const count = () => performance.getEntriesByName('save').length;
      document.querySelectorAll('#segments button')[1].click();
      for (let i = 0; i < edits; i++) {
        const before = count();
        document.getElementById(i % 2 ? 'wider' : 'narrower').click();
        while (count() === before) await new Promise((r) => setTimeout(r, 0));
      }
      const summary = (name) => {
        const times = performance.getEntriesByName(name).map((e) => e.duration).sort((x, y) => x - y);
        const at = (q) => +times[Math.min(times.length - 1, Math.floor(q * times.length))].toFixed(2);
        return `n=${times.length} median ${at(0.5)} p95 ${at(0.95)} max ${at(1)}`;
      };
      return `edit to commit: ${summary('save')} ms | transaction only: ${summary('transaction')} ms`;
    }, edits);
  const grow = (page, notes) =>
    page.evaluate(async (notes) => {
      for (let i = 0; i < notes; i++) {
        document.getElementById('note').value = `路口視線被擋住，建議退縮 ${i}`;
        const before = performance.getEntriesByName('save').length;
        document.getElementById('add-note').click();
        while (performance.getEntriesByName('save').length === before) await new Promise((r) => setTimeout(r, 0));
      }
    }, notes);

  for (const durability of ['default', 'strict']) {
    const device = `m${durability}`;
    const page = await tab(`device=${device}&durability=${durability}`);
    const size = async () => (await dump(page, `street-workshop-${device}`)).rooms[0].data.length;
    // The snapshot is only as new as the last fold of the log.
    for (const [label, notes] of [['small', 0], ['500 notes', 500]]) {
      await grow(page, notes);
      await saved(page);
      const times = await measure(page, 200);
      results.push(`time  durability=${durability} ${label} (${await size()} bytes sealed)\n        ${times}`);
    }
    await page.close();
  }
} finally {
  loads.sort((x, y) => x - y);
  results.push(`time  page loads: n=${loads.length} median ${loads[loads.length >> 1]} max ${loads.at(-1)} ms`);
  console.log(results.join('\n'));
  if (problems.length) console.log(`problems: ${JSON.stringify(problems.slice(0, 5))}`);
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
