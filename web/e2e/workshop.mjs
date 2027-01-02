// Real-browser checks of the workshop page: several tabs editing, pinning and voting, offline
// work, a phone, and the printed proposal. Same needs as run.mjs; nothing is installed:
//   PLAYWRIGHT_DIR=<.../node_modules/playwright> CHROME_PATH=<chrome> node web/e2e/workshop.mjs
// SHOTS=<directory> also keeps screenshots and the PDF; SLOW=6 imitates a slow computer;
// STREETS=100 first opens that many streets in three tabs each, to catch a connection that fails.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStreetServer } from '../serve.mjs';
import { connectionReport, connectionTimes, traceConnections } from './diagnose.mjs';
import { readQr, sampleQr } from '../test/qrread.ts';

const { PLAYWRIGHT_DIR, CHROME_PATH, SHOTS } = process.env;
assert.ok(PLAYWRIGHT_DIR && CHROME_PATH, 'set PLAYWRIGHT_DIR and CHROME_PATH');
const { chromium } = await import(pathToFileURL(join(PLAYWRIGHT_DIR, 'index.mjs')).href);

const server = createStreetServer();
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(join(tmpdir(), 'street-e2e-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: CHROME_PATH,
  acceptDownloads: true,
  viewport: { width: 1280, height: 900 },
  hasTouch: true,
});
context.setDefaultTimeout(8000);

const problems = [];
context.on('page', (page) => {
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('dialog', (d) => (problems.push(`dialog ${d.message()}`), d.dismiss()));
});

// Report-only policies included: they block nothing, so nothing else would show a violation.
await context.addInitScript(() =>
  addEventListener('securitypolicyviolation', (e) => console.error(`CSP ${e.disposition}: ${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)),
);

await context.addInitScript(traceConnections);

/** Every check starts alone: no tab of an earlier one, and nothing it stored, such as the language. */
const blank = context.pages()[0] ?? (await context.newPage());
const storage = await context.newCDPSession(blank);
const opened = [];
/** Notes how long the connections of the open tabs took; a slow one is shown even if nothing failed. */
async function noteConnections(name) {
  const times = await connectionTimes(context);
  opened.push(...times.opened);
  if (times.report) results.push(`slow connection during: ${name}\n${times.report}`);
}
async function startOver() {
  for (const page of context.pages()) if (page !== blank) await page.close();
  await storage.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
}
// SLOW=6 makes the scripts of every page six times slower.
const SLOW = Number(process.env.SLOW ?? 1);

const results = [];
async function check(name, body) {
  const start = Date.now();
  try {
    await startOver();
    await body();
    results.push(`ok    ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
    await noteConnections(name);
  } catch (error) {
    results.push(`FAIL  ${name}: ${String(error.message).split('\n').slice(0, 12).join(' | ')}\n${await connectionReport(context)}`);
    process.exitCode = 1;
  }
}
async function until(what, body, ms = 6000) {
  const end = Date.now() + ms;
  while (!(await body())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}
const hashOf = (page) => page.getAttribute('body', 'data-hash');
const converged = (...pages) =>
  until('equal hashes', async () => {
    const all = await Promise.all(pages.map(hashOf));
    return all[0] !== null && all.every((h) => h === all[0]);
  });
const peers = (page, n) => page.waitForSelector(`body[data-peers="${n}"]`);
// An edit is drawn one task later.
const settled = (page) => until('a drawn page', async () => (await hashOf(page)) !== null);
const act = async (page, selector) => {
  await page.click(selector);
  await settled(page);
};
async function tab(query, hash = '', value = 'ready') {
  const page = await context.newPage();
  if (SLOW > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: SLOW });
  await page.goto(`${origin}/?${query}${hash}`);
  await page.waitForSelector(`body[data-state="${value}"]`);
  if (value === 'ready') await page.waitForSelector('#blocks button');
  return page;
}
/** A new street, open in one tab per name; the first is in front, as clicks in the others wait for throttled frames. */
async function street(...names) {
  const first = await tab(`device=${names[0]}`);
  const tabs = [first];
  for (const name of names.slice(1)) tabs.push(await tab(`device=${name}`, new URL(first.url()).hash));
  for (const page of tabs) await peers(page, names.length - 1);
  await converged(...tabs);
  await first.bringToFront();
  return tabs;
}
const text = (page, selector) => page.locator(selector).innerText();
/** "車道 3.5" for every block, left to right. */
const blocks = (page) =>
  page.locator('#blocks button').evaluateAll((all) =>
    all.map((b) => b.getAttribute('aria-label').replace(/^第 \d+ 塊，(.+)，(.+) 公尺$/, '$1 $2')),
  );
const shows = (page, list) => until(`blocks ${list}`, async () => (await blocks(page)).join() === list.join());
const block = (page, i) => page.locator('#blocks button').nth(i);
/** Where something is, in one step: a redraw in between would hand over an element that is gone. */
const boxOf = (page, selector, i = 0) =>
  page.evaluate(([selector, i]) => {
    const { x, y, width, height } = document.querySelectorAll(selector)[i].getBoundingClientRect();
    return { x, y, width, height };
  }, [selector, i]);
const plan = (page, name) => page.locator('#plans button', { hasText: name });
const rank = (page, name) => page.locator('#ballot button', { hasText: name });
const addPin = async (page, note, place) => {
  if (place) await page.selectOption('#pin-place', { label: place });
  await page.fill('#pin-text', note);
  await act(page, '#add-pin');
};
/** Waits for a message and takes it away, so that it cannot be mistaken for the answer to a later action. */
const message = (page, pattern) =>
  until(`message ${pattern}`, () =>
    page.evaluate(([source, flags]) => {
      const box = document.getElementById('message');
      const found = new RegExp(source, flags).test(box.innerText);
      if (found) box.textContent = '';
      return found;
    }, [pattern.source, pattern.flags]),
  );
const count = (page, selector, n) => until(`${n} of ${selector}`, async () => (await page.locator(selector).count()) === n);
const placed = (page, place) => until(`the place ${place}`, async () => (await page.locator('#pin-place option:checked').innerText()) === place);
const speaks = (page, language) => page.waitForSelector(`html[lang="${language}"]`);
/** The plans 方案 A and 公車優先, both copies of the street; the second one stays on screen. */
const addPlans = async (page) => {
  await act(page, '#add-plan');
  await act(page, '#add-plan');
  await page.fill('#plan-name', '公車優先');
  await page.press('#plan-name', 'Enter');
  await settled(page);
  await until('both plans', async () => (await plan(page, /^(方案 A|公車優先)$/).count()) === 2);
};
/** What a workshop leaves behind: two plans, five comments and a vote won by 公車優先. */
const addMeeting = async (page) => {
  await addPlans(page);
  for (const note of ['右轉死角', '電箱佔滿人行道', '公車停靠時擋住車道', '機車停在騎樓']) await addPin(page, note);
  await addPin(page, '路口沒有行穿線', '路口');
  await rank(page, '公車優先').click();
  await act(page, '#cast');
  await until('the vote', async () => /「公車優先」勝出，共 1 票/.test(await text(page, '#verdict')));
};
const upload = (page, id, name, body) =>
  page.setInputFiles(id, { name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) });
const saveAs = async (page, selector) => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  return readFile(await download.path());
};
const shot = (page, name, options = {}) =>
  SHOTS ? page.screenshot({ path: join(SHOTS, `${name}.png`), ...options }) : undefined;

const START = ['人行道 2', '車道 3.5', '車道 3.5', '車道 3.5', '車道 3.5', '人行道 2'];

const STREETS = Number(process.env.STREETS ?? 0);

try {
  for (let i = 1; i <= STREETS; i++) await check(`street ${i} of ${STREETS}`, () => street('a', 'b', 'c'));

  await check('three tabs show the same street', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    for (const page of [a, b, c]) await shows(page, START);
    assert.match(await text(a, '#metrics'), /約 15,100 人[^]*14 秒[^]*18 秒/);
  });

  await check('simultaneous edits converge, and the others see who edits what', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    await block(a, 1).click();
    await block(b, 5).click();
    await count(c, '#cursors .editing', 2);
    assert.match(await text(c, '#cursors'), /參與者 #\d+ 編輯中/);
    await Promise.all([a.click('#narrower'), b.click('#wider'), c.click('#palette [data-kind="refuge"]')]);
    await until('all three edits', async () => (await blocks(a)).join().includes('庇護島'));
    await converged(a, b, c);
    assert.deepEqual(await blocks(a), ['人行道 2', '車道 3.4', '車道 3.5', '車道 3.5', '車道 3.5', '人行道 2.1', '庇護島 1.5']);
  });

  await check('mouse: drag to reorder, drag the edge to resize', async () => {
    const [a, b] = await street('a', 'b');
    await act(a, '#palette [data-kind="refuge"]');
    await shows(a, [...START, '庇護島 1.5']);
    const centre = async (i) => {
      const box = await boxOf(a, '#blocks button', i);
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const [x, y] = await centre(6);
    const [to] = await centre(3);
    await a.mouse.move(x, y);
    await a.mouse.down();
    await a.mouse.move(to + 30, y, { steps: 5 });
    await a.mouse.move(to, y, { steps: 5 });
    await a.mouse.up();
    await shows(b, ['人行道 2', '車道 3.5', '車道 3.5', '庇護島 1.5', '車道 3.5', '車道 3.5', '人行道 2']);
    await converged(a, b);
    const handle = await boxOf(a, '#handle');
    const strip = await boxOf(a, '#blocks');
    await a.mouse.move(handle.x + handle.width / 2, y);
    await a.mouse.down();
    await a.mouse.move(handle.x + handle.width / 2 + (strip.width * 50) / 2000, y, { steps: 5 });
    await a.mouse.up();
    await until('a wider refuge on B', async () => (await blocks(b))[3] === '庇護島 2');
    await converged(a, b);
    assert.match(await text(a, '#metrics'), /分 2 段，最長一段 7 公尺/);
  });

  await check('keyboard: select, reorder, resize, delete and undo', async () => {
    const [a, b] = await street('a', 'b');
    await act(a, '#palette [data-kind="refuge"]');
    await shows(a, [...START, '庇護島 1.5']);
    await block(a, 0).focus();
    for (let i = 0; i < 6; i++) await a.keyboard.press('ArrowRight');
    await until('the refuge chosen', async () => (await text(a, '#chosen')) === '7. 庇護島');
    await a.keyboard.press('Shift+ArrowLeft');
    await until('the move', async () => (await blocks(a))[5] === '庇護島 1.5');
    await a.keyboard.press('-');
    await until('the resize', async () => (await blocks(a))[5] === '庇護島 1.4');
    await a.keyboard.press('Delete');
    await until('the delete', async () => (await blocks(a)).length === 6);
    await act(a, '#undo');
    await until('the block back', async () => (await blocks(b))[5] === '庇護島 1.4');
    await converged(a, b);
  });

  await check('widths stay inside the limits and the reason is shown', async () => {
    const [a, b] = await street('a', 'b');
    await block(a, 2).click();
    await a.fill('#width', '9');
    await a.press('#width', 'Enter');
    await message(a, /路寬已經用完/);
    await act(a, '#undo');
    await a.fill('#total', '5');
    await a.press('#total', 'Enter');
    await message(a, /路寬要在/);
    await until('the old width back', async () => (await a.inputValue('#total')) === '20');
    for (const page of [a, b]) await shows(page, START);
    await converged(a, b);
  });

  await check('a section file round trips, and a bad one changes nothing', async () => {
    const [a, b] = await street('a', 'b');
    const before = await blocks(a);
    const file = await saveAs(a, '#export-section');
    assert.equal(JSON.parse(file).format, 'street-workshop-section');
    await block(a, 0).click();
    await act(a, '#delete');
    await until('one block less on B', async () => (await blocks(b)).length === before.length - 1);
    await upload(a, '#import-section', 'street.json', file);
    await shows(b, before);
    await converged(a, b);
    const hash = await hashOf(a);
    for (const bad of ['{', '{}', file.toString().replace('"car"', '"<b>"'), file.toString().replace(/"widthCm": \d+/, '"widthCm": -5'), 'x'.repeat(70_000)]) {
      await upload(a, '#import-section', 'bad.json', bad);
      await message(a, /沒有匯入/);
      assert.equal(await hashOf(a), hash);
    }
  });

  await check('plans are copies that leave the street as it is alone', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    const before = await blocks(a);
    await act(a, '#add-plan');
    await converged(a, b, c);
    await plan(b, '方案 A').click();
    await block(b, 1).click();
    await act(b, '#delete');
    await act(b, '#palette [data-kind="bike"]');
    await until('the edit on A', async () => (await blocks(a)).includes('自行車道 2'));
    await plan(c, '現況').click();
    await shows(c, before);
    await act(c, '#add-plan');
    await c.fill('#plan-name', '公車優先');
    await c.press('#plan-name', 'Enter');
    await until('the name on A', async () => (await plan(a, '公車優先').count()) === 1);
    await act(c, '#delete-plan');
    await until('the plan gone on A', async () => (await plan(a, '公車優先').count()) === 0);
    await act(c, '#undo');
    await until('the plan back on A', async () => (await plan(a, '公車優先').count()) === 1);
    await converged(a, b, c);
  });

  await check('pins reach everyone as plain text, and can be removed', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    await addPin(a, '<img src=x onerror=alert(1)> 右轉死角', '第 2 塊，車道');
    await addPin(b, '電箱佔滿人行道');
    await addPin(c, '路口沒有行穿線', '路口');
    for (const page of [a, b, c]) await count(page, '#pins li', 3);
    assert.match(await text(c, '#pins'), /現況，左起 3\.\d+ 公尺\s*<img src=x onerror=alert\(1\)> 右轉死角/);
    assert.match(await text(a, '#pins'), /現況，路口\s*路口沒有行穿線/);
    assert.equal(await a.locator('#pins img').count(), 0);
    await a.click('#pin-pick');
    const box = await boxOf(a, '#blocks');
    await a.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await placed(a, '左起 10 公尺');
    await addPin(a, '暫時的');
    await count(b, '#pins li', 4);
    await b.locator('#pins li', { hasText: '暫時的' }).getByRole('button').click();
    await count(a, '#pins li', 3);
    await converged(a, b, c);
  });

  await check('ranked votes: one per browser, changeable, ties shown as ties', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    await addPlans(a);
    await converged(a, b, c);
    await rank(a, '方案 A').click();
    await rank(a, '公車優先').click();
    await act(a, '#cast');
    await until('one vote', async () => /「方案 A」勝出，共 1 票/.test(await text(b, '#verdict')));
    await rank(b, '公車優先').click();
    await act(b, '#cast');
    for (const page of [a, b, c]) await until('a tie', async () => /平手.*共 2 票/.test(await text(page, '#verdict')));
    // The same browser storage is the same voter, in another tab and after a reload.
    await rank(a, '方案 A').click();
    await act(a, '#cast');
    await until('the changed vote', async () => /「公車優先」勝出，共 2 票/.test(await text(c, '#verdict')));
    const twin = await tab('device=a', new URL(a.url()).hash);
    await peers(twin, 3);
    await until('my vote', async () => /你投的是：公車優先/.test(await text(twin, '#my-vote')));
    await twin.close();
  });

  await check('offline work on both sides merges after reconnecting', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    await addPlans(a);
    await converged(a, b, c);
    await a.click('#toggle');
    await peers(b, 1);
    await plan(a, '方案 A').click();
    await plan(b, '方案 A').click();
    await block(a, 0).click();
    await act(a, '#wider');
    await addPin(a, 'A 離線寫的', '路口');
    await rank(a, '方案 A').click();
    await act(a, '#cast');
    const last = (await blocks(b)).length - 1;
    await block(b, last).click();
    await act(b, '#delete');
    await addPin(b, 'B 離線寫的', '路口');
    await rank(b, '方案 A').click();
    await act(b, '#cast');
    assert.ok(!(await text(b, '#pins')).includes('A 離線寫的'));
    await a.click('#toggle');
    await peers(a, 2);
    await converged(a, b, c);
    for (const page of [a, b, c]) {
      assert.match(await text(page, '#pins'), /A 離線寫的[^]*B 離線寫的|B 離線寫的[^]*A 離線寫的/);
      assert.match(await text(page, '#verdict'), /「方案 A」勝出，共 2 票/);
    }
    assert.deepEqual(await blocks(a), await blocks(b));
    assert.equal((await blocks(a))[0], '人行道 2.1');
    assert.equal((await blocks(a)).length, last);
    await a.reload();
    await a.waitForSelector('#pins li:nth-child(2)');
    await peers(a, 2);
    await converged(a, b, c);
  });

  await check('a device without the document starts from a room file', async () => {
    const [a, b, c] = await street('a', 'b', 'c');
    await addPin(a, '電箱佔滿人行道');
    await converged(a, b, c);
    const file = await saveAs(a, '#export-sealed');
    const hash = await hashOf(a);
    for (const page of [a, b, c]) await page.click('#toggle');
    const other = await tab('device=z', new URL(a.url()).hash, 'waiting');
    await upload(other, '#import-first', 'bad.swse', file.subarray(0, 200));
    await message(other, /解不開/);
    await upload(other, '#import-first', 'street.swse', file);
    await other.waitForSelector('#blocks button');
    await until('the same document', async () => (await hashOf(other)) === hash);
    assert.match(await text(other, '#pins'), /電箱佔滿人行道/);
  });

  // ---- paper ----
  const sheets = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll('.sheet')].map((s) => {
        const box = s.getBoundingClientRect();
        const inside = [...s.querySelectorAll('*')].every((e) => {
          const r = e.getBoundingClientRect();
          return r.bottom <= box.bottom + 1 && r.right <= box.right + 1;
        });
        return { fits: s.scrollHeight <= s.clientHeight && inside, paper: getComputedStyle(s).backgroundColor, ink: getComputedStyle(s).color };
      }),
    );
  const pages = (pdf) => pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
  /** Goes through the dialog with the browser's own print window stubbed out. */
  const printed = async (a, button) => {
    await a.evaluate(() => (window.print = () => {}));
    await a.click('#print');
    await a.waitForSelector('#print-dialog[open]');
    const notice = await text(a, '#print-dialog');
    await a.click(button);
    await a.waitForSelector('.sheet', { state: 'attached' });
    await a.emulateMedia({ media: 'print', colorScheme: 'dark' });
    return notice;
  };
  const toPdf = async (a) => {
    const pdf = await a.pdf({ preferCSSPageSize: true, printBackground: true });
    await a.emulateMedia({ media: null, colorScheme: null });
    return pdf;
  };
  /** Reads the code from a picture of the page as it prints. */
  const scan = async (a, b) => {
    const png = (await a.locator('.qr').screenshot()).toString('base64');
    const { width, height, dark } = await b.evaluate(async (png) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const dark = Array.from({ length: data.length / 4 }, (_, i) => (data[i * 4] < 128 ? '1' : '0')).join('');
      return { width: bitmap.width, height: bitmap.height, dark };
    }, png);
    return readQr(sampleQr(width, height, (x, y) => dark[y * width + x] === '1'));
  };

  await check('the proposal is two white A4 pages and its QR code is the room link', async () => {
    const [a, b] = await street('a', 'b');
    await addMeeting(a);
    await a.fill('#title', '中山路一段');
    await a.press('#title', 'Enter');
    await settled(a);
    const notice = await printed(a, '#print-qr');
    assert.match(notice, /QR Code 含有房間金鑰[^]*任何人都能讀、改、刪/);
    assert.match(notice, /5 則留言都印得下/);
    for (const sheet of await sheets(a)) {
      assert.deepEqual(sheet, { fits: true, paper: 'rgb(255, 255, 255)', ink: 'rgb(0, 0, 0)' });
    }
    assert.equal(await a.locator('#screen').isVisible(), false);
    const paper = await text(a, '#proposal');
    for (const part of ['中山路一段', '改造前（現況）', '改造後：公車優先', '每小時運人量', '「公車優先」勝出', '路口沒有行穿線', '估算']) {
      assert.ok(paper.includes(part), part);
    }
    const link = new URL(a.url()).hash;
    assert.ok(!paper.includes(link.split('key=')[1]), 'the key is only in the code');
    assert.equal(await scan(a, b), `${origin}/${link}`);
    await shot(a, 'print-dark-mode', { fullPage: true });
    await shot(b, 'desktop-1280', { fullPage: true });
    const pdf = await toPdf(a);
    assert.equal(pages(pdf), 2);
    if (SHOTS) await writeFile(join(SHOTS, 'proposal.pdf'), pdf);
  });

  await check('without the QR code there is none, and the browser’s own print menu adds none', async () => {
    const [a] = await street('a');
    await addMeeting(a);
    await printed(a, '#print-plain');
    assert.equal(await a.locator('.qr').count(), 0);
    assert.equal(pages(await toPdf(a)), 2);
    await count(a, '.sheet', 0);
    await a.evaluate(() => dispatchEvent(new Event('beforeprint')));
    assert.equal(await a.locator('.sheet').count(), 2);
    assert.equal(await a.locator('.qr').count(), 0);
    await a.evaluate(() => dispatchEvent(new Event('afterprint')));
  });

  await check('with every warning and far too many pins it is still two pages, and says what is missing', async () => {
    const [a] = await street('a');
    await addMeeting(a);
    const narrow = { format: 'street-workshop-section', version: 1, totalCm: 2000, segments: [] };
    const put = (kind, widthCm) => narrow.segments.push({ kind, widthCm });
    for (const [kind, width] of [['car', 280], ['sidewalk', 150], ['car', 280], ['bus-bay', 300], ['bus-lane', 300], ['refuge', 100], ['car', 280], ['buffer', 30]]) put(kind, width);
    for (const name of ['現況', '公車優先']) {
      await plan(a, name).click();
      await upload(a, '#import-section', 'narrow.json', JSON.stringify(narrow));
      await message(a, /已用檔案取代/);
    }
    await count(a, '#warnings li', 7);
    const long = '這一段人行道被變電箱和機車佔滿，輪椅要繞到車道上。'.repeat(7);
    for (let i = 0; i < 40; i++) await addPin(a, `${i} ${long}`);
    const notice = await printed(a, '#print-qr');
    const [, all, without, withQr] = /留言共 (\d+) 則。不印 QR Code 印得下前 (\d+) 則，印 QR Code 印得下前 (\d+) 則/.exec(notice).map(Number);
    assert.ok(all === 45 && withQr > 0 && withQr <= without && without < all, notice);
    assert.equal(await a.locator('#proposal .pins li').count(), withQr);
    assert.match(await text(a, '#proposal .more'), new RegExp(`另有 ${all - withQr} 則沒有印出來`));
    for (const sheet of await sheets(a)) assert.equal(sheet.fits, true);
    const pdf = await toPdf(a);
    assert.equal(pages(pdf), 2);
    if (SHOTS) await writeFile(join(SHOTS, 'proposal-full.pdf'), pdf);
    const list = (await saveAs(a, '#save-pins')).toString();
    assert.equal(list.trim().split('\n').length, all);
    assert.ok(list.includes(`39 ${long}`));
  });

  // ---- languages and accessibility ----
  /** Chinese on screen, or in what a screen reader gets, outside parts marked as Chinese. */
  const chinese = (page) =>
    page.evaluate(() => {
      const found = [];
      const han = /[\p{Script=Han}\u3000-\u303f\uff01-\uff0a\uff0c-\uffef]/u;
      for (const el of document.querySelectorAll('html, title, body, body *')) {
        if (el.closest('script, [lang^="zh"]')) continue;
        const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.data);
        for (const text of [...own, el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title')]) {
          if (text && han.test(text)) found.push(`${el.tagName} ${el.id} ${text.trim()}`);
        }
      }
      return found;
    });

  await check('English: nothing Chinese is left on the page, in messages or on paper, and the choice is kept', async () => {
    const page = await tab('device=en');
    await speaks(page, 'zh-Hant-TW');
    await page.click('#language');
    await speaks(page, 'en');
    assert.equal(await page.title(), 'Street Redesign Workshop');
    assert.equal(await block(page, 0).getAttribute('aria-label'), 'Block 1, Sidewalk, 2 m');
    const clean = async (when) => assert.deepEqual(await chinese(page), [], when);
    await clean('at the start');
    const narrow = [['car', 280], ['sidewalk', 150], ['car', 280], ['bus-bay', 300], ['bus-lane', 300], ['refuge', 100], ['car', 280], ['buffer', 30]];
    const file = { format: 'street-workshop-section', version: 1, totalCm: 2000, segments: narrow.map(([kind, widthCm]) => ({ kind, widthCm })) };
    await act(page, '#add-plan');
    await message(page, /Copied “Existing street” to “Plan A”/);
    await clean('with a plan');
    await act(page, '#add-plan');
    for (const name of ['Existing street', 'Plan B']) {
      await plan(page, name).click();
      await upload(page, '#import-section', 'narrow.json', JSON.stringify(file));
      await message(page, /Replaced the blocks/);
    }
    await count(page, '#warnings li', 7);
    await clean('with every reminder');
    await upload(page, '#import-section', 'bad.json', JSON.stringify({ ...file, segments: [{ kind: 'car', widthCm: 1 }] }));
    await message(page, /width of block 1 \(Car lane\)/);
    await page.click('#palette [data-kind="bus-lane"]');
    await message(page, /does not fit/);
    for (const note of ['Blind corner', 'No crossing here']) await addPin(page, note, 'Junction');
    await rank(page, 'Plan B').click();
    await act(page, '#cast');
    await until('the vote', async () => /“Plan B” wins. 1 ballot in all/.test(await text(page, '#verdict')));
    await act(page, '#undo');
    await page.click('#toggle');
    await until('no connection', async () => /^Disconnected/.test(await text(page, '#peers')));
    await clean('with pins, a vote and no connection');
    await page.click('#toggle');
    await page.fill('#title', 'Main Street');
    await page.press('#title', 'Enter');
    await settled(page);
    assert.match((await saveAs(page, '#save-pins')).toString(), /^1\. Plan B, Junction: /);

    await rank(page, 'Plan B').click();
    await act(page, '#cast');
    for (let i = 0; i < 30; i++) await addPin(page, `${i} ${'Parked scooters and a utility box leave no room for wheelchairs here. '.repeat(2)}`);
    await page.evaluate(() => (window.print = () => {}));
    await page.click('#print');
    await page.waitForSelector('#print-dialog[open]');
    assert.match(await text(page, '#print-dialog'), /There are 32 comments[^]*holds the key of the room/);
    await clean('with the print dialog');
    await page.click('#print-qr');
    await page.waitForSelector('.sheet', { state: 'attached' });
    await clean('with the proposal');
    await page.emulateMedia({ media: 'print' });
    for (const sheet of await sheets(page)) assert.equal(sheet.fits, true);
    await shot(page, 'proposal-en', { fullPage: true });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    assert.equal(pages(pdf), 2);
    if (SHOTS) await writeFile(join(SHOTS, 'proposal-en.pdf'), pdf);
    await page.emulateMedia({ media: null });

    await page.reload();
    await page.waitForSelector('#blocks button');
    await speaks(page, 'en');
    await clean('after a reload');
    await shot(page, 'desktop-en', { fullPage: true });
    const back = page.locator('#language');
    assert.deepEqual([await back.innerText(), await back.getAttribute('lang')], ['中文', 'zh-Hant-TW']);
    await back.click();
    await speaks(page, 'zh-Hant-TW');
    assert.equal(await text(page, '#undo'), '撤銷');
    assert.match(await text(page, '#verdict'), /勝出/);
    await page.close();
  });

  await check('a screen reader hears about the others, not about oneself, and not too often', async () => {
    const [one, two] = await street('g', 'h');
    for (const page of [one, two]) {
      await page.evaluate(() => {
        globalThis.heard = [];
        for (const el of document.querySelectorAll('[aria-live], [role="status"]')) {
          new MutationObserver(() => heard.push({ id: el.id, text: el.textContent, at: performance.now() })).observe(el, { childList: true, characterData: true, subtree: true });
        }
      });
    }
    await block(one, 1).click();
    for (let i = 0; i < 6; i++) await act(one, '#narrower');
    await addPin(one, '路口太寬', '路口');
    await converged(one, two);
    await until('the pin in the news', () => two.evaluate(() => heard.some((h) => h.id === 'others' && h.text.includes('新增 1 則留言'))), 9000);
    const heard = (page, id) => page.evaluate((id) => globalThis.heard.filter((h) => h.id === id), id);
    const news = await heard(two, 'others');
    assert.equal(news[0].text, '其他人：修改了「現況」的斷面。');
    for (let i = 1; i < news.length; i++) assert.ok(news[i].at - news[i - 1].at > 4900, JSON.stringify(news));
    assert.ok(news.length <= 3, JSON.stringify(news));
    assert.deepEqual(await heard(one, 'others'), []);
    // Redrawing must not write the same words into a live region again.
    for (const page of [one, two]) for (const id of ['peers', 'my-vote']) assert.deepEqual(await heard(page, id), [], id);
    await one.close();
    await two.close();
  });

  await check('the keyboard reaches every control, the focus shows, and a pin can be placed', async () => {
    const page = await tab('device=k');
    await act(page, '#add-plan');
    await act(page, '#add-plan');
    await page.keyboard.press('Shift+Tab');
    await page.evaluate(() => document.activeElement.blur());
    await page.locator('#title').focus();
    const wanted = await page.evaluate(() =>
      [...document.querySelectorAll('button, input, select, textarea, summary, [tabindex="0"]')]
        .filter((e) => e.checkVisibility({ visibilityProperty: true }) && !e.disabled)
        .map((e, i) => (e.dataset.stop = String(i))),
    );
    const reached = new Set();
    for (let i = 0; i < wanted.length + 10; i++) {
      // One step at a time: a redraw replaces buttons, and the new ones carry no mark.
      const { stop, seen, what } = await page.evaluate(() => {
        const e = document.activeElement;
        const ring = getComputedStyle(e.type === 'file' ? e.closest('.file') : e);
        return { stop: e.dataset.stop, seen: ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) >= 2, what: e.id || e.textContent };
      });
      if (stop !== undefined) {
        assert.ok(seen, `no focus ring on ${what}`);
        reached.add(stop);
      }
      await page.keyboard.press('Tab');
    }
    assert.deepEqual(wanted.filter((w) => !reached.has(w)), []);

    await page.locator('#pin-pick').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await page.getAttribute('#pin-pick', 'aria-pressed'), 'false');
    await page.keyboard.press('Enter');
    await block(page, 1).focus();
    await page.keyboard.press('Enter');
    // The second block runs from 2 to 5.5 m.
    await placed(page, '左起 3.8 公尺');
    await page.keyboard.type('鍵盤插的');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await count(page, '#pins li', 1);
    await page.locator('#pins button').focus();
    await page.keyboard.press('Enter');
    await count(page, '#pins li', 0);
    await page.locator('#delete-plan').focus();
    await page.keyboard.press('Enter');
    await until('the focus on the existing street', () => page.evaluate(() => document.activeElement?.textContent === '現況'));
    await page.close();
  });

  await check('forced colors: selection, focus and disabled controls stay visible', async () => {
    const page = await tab('device=hc');
    await act(page, '#add-plan');
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' });
    await block(page, 1).focus();
    await page.keyboard.press('ArrowRight');
    const look = await page.evaluate(() => {
      const style = (selector) => getComputedStyle(document.querySelector(selector));
      const probe = (colour) => {
        const el = document.body.appendChild(document.createElement('i'));
        el.style.color = colour;
        const value = getComputedStyle(el).color;
        el.remove();
        return value;
      };
      const block = getComputedStyle(document.activeElement);
      return {
        mark: block.boxShadow,
        ring: `${block.outlineStyle} ${block.outlineColor}`,
        tab: style('#plans [aria-pressed="true"]').backgroundColor === probe('Highlight'),
        disabled: style('#redo').color === probe('GrayText') && style('#redo').opacity === '1',
      };
    });
    assert.match(look.mark, /rgb\(45, 90, 142\)/);
    assert.equal(look.ring, 'solid rgb(26, 26, 26)');
    assert.ok(look.tab && look.disabled, JSON.stringify(look));
    // Not `fullPage`: those pictures come out without the forced colors.
    await shot(page, 'forced-colors');
    await page.close();
  });

  // ---- a phone ----
  await check('390 and 320 pixels: no sideways scrolling, the street on the first screen, touch works', async () => {
    const phone = await tab('device=phone');
    // Also with letters further apart: other systems have wider fonts, and titles and buttons then take more lines.
    for (const wide of [false, true]) {
      await phone.evaluate((wide) => {
        const sheet = new CSSStyleSheet();
        if (wide) sheet.replaceSync(':root, button, input { letter-spacing: 0.08em; }');
        document.adoptedStyleSheets = [sheet];
      }, wide);
      for (const [width, language] of [[320, 'en'], [390, 'en'], [320, 'zh-Hant-TW'], [390, 'zh-Hant-TW']]) {
        const where = `${width} px, ${language}${wide ? ', wide letters' : ''}`;
        await phone.setViewportSize({ width, height: 844 });
        if ((await phone.getAttribute('html', 'lang')) !== language) await phone.click('#language');
        await speaks(phone, language);
        await until(`a window of ${where}`, () => phone.evaluate((width) => innerWidth === width, width));
        // Two frames: what follows the size of the street is drawn after the first.
        await phone.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const scroll = await phone.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(scroll <= width, `${scroll} px wide at ${where}`);
        if (!wide) await shot(phone, `phone-${width}-${language.slice(0, 2)}`, { fullPage: true });
        const parts = await phone.evaluate(() =>
          ['h1', '#peers', '#language', '#title', '#plans', '#street'].map((selector) => {
            const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
            return [selector, Math.round(top), Math.round(bottom)];
          }),
        );
        const end = parts.at(-1)[2];
        assert.ok(end < 844 / 2, `street ends at ${end} at ${where}: ${parts.map(([name, top, bottom]) => `${name} ${top}-${bottom}`).join(', ')}`);
      }
    }
    await phone.evaluate(() => (document.adoptedStyleSheets = []));
    await block(phone, 2).tap();
    await phone.locator('#wider').tap();
    await until('a wider lane', async () => (await blocks(phone))[2] === '車道 3.6');
    const box = await boxOf(phone, '#blocks button', 1);
    const y = box.y + box.height / 2;
    const target = await boxOf(phone, '#blocks button', 4);
    const cdp = await context.newCDPSession(phone);
    const touch = (type, x) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', box.x + 10);
    for (const x of [box.x + 30, box.x + 60, target.x + 10]) await touch('touchMove', x);
    await touch('touchEnd');
    await until('the moved lane', async () => (await blocks(phone))[1] === '車道 3.6');
    // In one step: every redraw replaces the plan buttons, and a locator can hand over ones just removed.
    const [seen, small] = await phone.evaluate(() => {
      const all = [...document.querySelectorAll('button, input, select')].filter(
        (e) => e.checkVisibility({ visibilityProperty: true }) && !e.closest('#blocks') && e.type !== 'file',
      );
      const height = (e) => e.getBoundingClientRect().height;
      return [all.length, all.filter((e) => height(e) < 43).map((e) => `${e.id || e.textContent} ${height(e)}`)];
    });
    assert.ok(seen > 10, `only ${seen} controls measured`);
    assert.deepEqual(small, []);
    await act(phone, '#add-plan');
    await shot(phone, 'phone-390', { fullPage: true });
    await shot(phone, 'phone-390-first-screen');
    await phone.emulateMedia({ colorScheme: 'dark' });
    await shot(phone, 'phone-390-dark', { fullPage: true });
    await phone.close();
  });

  await check('no page errors, console errors, dialogs or policy violations', async () => {
    assert.deepEqual(problems, []);
  });
} finally {
  opened.sort((x, y) => x - y);
  results.push(`time  connections: n=${opened.length} median ${opened[opened.length >> 1]} p95 ${opened[Math.floor(opened.length * 0.95)]} max ${opened.at(-1)} ms`);
  console.log(results.join('\n'));
  if (problems.length) console.log(`problems: ${JSON.stringify(problems.slice(0, 5))}`);
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
