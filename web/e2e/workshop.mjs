// Real-browser checks of the workshop page: several tabs editing, pinning and voting, offline
// work, a phone, and the printed proposal. Same needs as run.mjs; nothing is installed:
//   PLAYWRIGHT_DIR=<.../node_modules/playwright> CHROME_PATH=<chrome> node web/e2e/workshop.mjs
// SHOTS=<directory> also keeps screenshots and the PDF.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStreetServer } from '../serve.mjs';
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

const results = [];
async function check(name, body) {
  const start = Date.now();
  try {
    await body();
    results.push(`ok    ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
  } catch (error) {
    results.push(`FAIL  ${name}: ${String(error.message).split('\n').slice(0, 12).join(' | ')}`);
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
  await page.goto(`${origin}/?${query}${hash}`);
  await page.waitForSelector(`body[data-state="${value}"]`);
  if (value === 'ready') await page.waitForSelector('#blocks button');
  return page;
}
const text = (page, selector) => page.locator(selector).innerText();
/** "車道 3.5" for every block, left to right. */
const blocks = (page) =>
  page.locator('#blocks button').evaluateAll((all) =>
    all.map((b) => b.getAttribute('aria-label').replace(/^第 \d+ 塊，(.+)，(.+) 公尺$/, '$1 $2')),
  );
const shows = (page, list) => until(`blocks ${list}`, async () => (await blocks(page)).join() === list.join());
const block = (page, i) => page.locator('#blocks button').nth(i);
const plan = (page, name) => page.locator('#plans button', { hasText: name });
const rank = (page, name) => page.locator('#ballot button', { hasText: name });
const addPin = async (page, note, place) => {
  if (place) await page.selectOption('#pin-place', { label: place });
  await page.fill('#pin-text', note);
  await act(page, '#add-pin');
};
const message = (page, pattern) => until(`message ${pattern}`, async () => pattern.test(await text(page, '#message')));
const upload = (page, id, name, body) =>
  page.setInputFiles(id, { name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) });
const saveAs = async (page, selector) => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  return readFile(await download.path());
};
const shot = (page, name, options = {}) =>
  SHOTS ? page.screenshot({ path: join(SHOTS, `${name}.png`), ...options }) : undefined;

const START = ['人行道 2', '車道 3.5', '車道 3.5', '車道 3.5', '車道 3.5', '人行道 2'];
let a;
let b;
let c;
let link;

try {
  a = await tab('device=a');
  link = new URL(a.url()).hash;
  b = await tab('device=b', link);
  c = await tab('device=c', link);

  await check('three tabs show the same street', async () => {
    for (const page of [a, b, c]) {
      await peers(page, 2);
      await shows(page, START);
    }
    await converged(a, b, c);
    assert.match(await text(a, '#metrics'), /約 15,100 人[^]*14 秒[^]*18 秒/);
  });

  await check('simultaneous edits converge, and the others see who edits what', async () => {
    await block(a, 1).click();
    await block(b, 5).click();
    await until('the tag on C', async () => (await c.locator('#cursors .editing').count()) === 2);
    assert.match(await text(c, '#cursors'), /參與者 #\d+ 編輯中/);
    await Promise.all([a.click('#narrower'), b.click('#wider'), c.click('#palette [data-kind="refuge"]')]);
    await until('all three edits', async () => (await blocks(a)).join().includes('庇護島'));
    await converged(a, b, c);
    assert.deepEqual(await blocks(a), ['人行道 2', '車道 3.4', '車道 3.5', '車道 3.5', '車道 3.5', '人行道 2.1', '庇護島 1.5']);
  });

  await check('mouse: drag to reorder, drag the edge to resize', async () => {
    const centre = async (i) => {
      const box = await block(a, i).boundingBox();
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const [x, y] = await centre(6);
    const [to] = await centre(3);
    await a.mouse.move(x, y);
    await a.mouse.down();
    await a.mouse.move(to + 30, y, { steps: 5 });
    await a.mouse.move(to, y, { steps: 5 });
    await a.mouse.up();
    await shows(b, ['人行道 2', '車道 3.4', '車道 3.5', '庇護島 1.5', '車道 3.5', '車道 3.5', '人行道 2.1']);
    const handle = await a.locator('#handle').boundingBox();
    const street = await a.locator('#blocks').boundingBox();
    await a.mouse.move(handle.x + handle.width / 2, y);
    await a.mouse.down();
    await a.mouse.move(handle.x + handle.width / 2 + (street.width * 50) / 2000, y, { steps: 5 });
    await a.mouse.up();
    await until('a wider refuge on B', async () => (await blocks(b))[3] === '庇護島 2');
    assert.match(await text(a, '#metrics'), /分 2 段，最長一段 7 公尺/);
  });

  await check('keyboard: select, reorder, resize, delete and undo', async () => {
    await block(a, 0).focus();
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight']) await a.keyboard.press(key);
    await settled(a);
    assert.equal(await text(a, '#chosen'), '4. 庇護島');
    await a.keyboard.press('Shift+ArrowLeft');
    await until('the move', async () => (await blocks(a))[2] === '庇護島 2');
    await a.keyboard.press('-');
    await until('the resize', async () => (await blocks(a))[2] === '庇護島 1.9');
    await a.keyboard.press('Delete');
    await until('the delete', async () => (await blocks(a)).length === 6);
    await act(a, '#undo');
    await until('the block back', async () => (await blocks(b))[2] === '庇護島 1.9');
    await converged(a, b, c);
  });

  await check('widths stay inside the limits and the reason is shown', async () => {
    const before = await hashOf(a);
    await block(a, 2).click();
    await a.fill('#width', '9');
    await a.press('#width', 'Enter');
    await message(a, /路寬已經用完/);
    await act(a, '#undo');
    await a.fill('#total', '5');
    await a.press('#total', 'Enter');
    await message(a, /路寬要在/);
    assert.equal(await a.inputValue('#total'), '20');
    await settled(a);
    assert.notEqual(before, null);
    await converged(a, b, c);
  });

  await check('a section file round trips, and a bad one changes nothing', async () => {
    const before = await blocks(a);
    const file = await saveAs(a, '#export-section');
    assert.equal(JSON.parse(file).format, 'street-workshop-section');
    await block(a, 0).click();
    await act(a, '#delete');
    await until('one block less on B', async () => (await blocks(b)).length === before.length - 1);
    await upload(a, '#import-section', 'street.json', file);
    await shows(b, before);
    await converged(a, b, c);
    const hash = await hashOf(a);
    for (const bad of ['{', '{}', file.toString().replace('"car"', '"<b>"'), file.toString().replace(/"widthCm": \d+/, '"widthCm": -5'), 'x'.repeat(70_000)]) {
      await a.evaluate(() => (document.getElementById('message').textContent = ''));
      await upload(a, '#import-section', 'bad.json', bad);
      await message(a, /沒有匯入/);
      assert.equal(await hashOf(a), hash);
    }
  });

  await check('plans are copies that leave the street as it is alone', async () => {
    const street = await blocks(a);
    await act(a, '#add-plan');
    await until('plan A on B', async () => (await plan(b, '方案 A').count()) === 1);
    await plan(b, '方案 A').click();
    await block(b, 1).click();
    await act(b, '#delete');
    await act(b, '#palette [data-kind="bike"]');
    await until('the edit on A', async () => (await blocks(a)).includes('自行車道 2'));
    await plan(c, '現況').click();
    assert.deepEqual(await blocks(c), street);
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
    await plan(a, '現況').click();
    await addPin(a, '<img src=x onerror=alert(1)> 右轉死角', '第 2 塊，車道');
    await addPin(b, '電箱佔滿人行道');
    await addPin(c, '路口沒有行穿線', '路口');
    for (const page of [a, b, c]) await until('three pins', async () => (await page.locator('#pins li').count()) === 3);
    assert.match(await text(c, '#pins'), /現況，左起 3\.\d+ 公尺\s*<img src=x onerror=alert\(1\)> 右轉死角/);
    assert.match(await text(a, '#pins'), /現況，路口\s*路口沒有行穿線/);
    assert.equal(await a.locator('#pins img').count(), 0);
    await a.click('#pin-pick');
    const box = await a.locator('#blocks').boundingBox();
    await a.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await a.locator('#pin-place option:checked').innerText(), '左起 10 公尺');
    await addPin(a, '暫時的');
    await until('a fourth pin', async () => (await b.locator('#pins li').count()) === 4);
    await b.locator('#pins li', { hasText: '暫時的' }).getByRole('button').click();
    await until('the pin gone', async () => (await a.locator('#pins li').count()) === 3);
    await converged(a, b, c);
  });

  await check('ranked votes: one per browser, changeable, ties shown as ties', async () => {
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
    const twin = await tab('device=a', link);
    await peers(twin, 3);
    await until('my vote', async () => /你投的是：公車優先/.test(await text(twin, '#my-vote')));
    await twin.close();
    await peers(a, 2);
  });

  await check('offline work on both sides merges after reconnecting', async () => {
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
      assert.match(await text(page, '#verdict'), /「公車優先」勝出，共 2 票/);
    }
    assert.deepEqual(await blocks(a), await blocks(b));
    assert.equal((await blocks(a))[0], '人行道 2.1');
    assert.equal((await blocks(a)).length, last);
    await a.reload();
    await a.waitForSelector('#pins li:nth-child(5)');
    await peers(a, 2);
    await converged(a, b, c);
  });

  await check('a device without the document starts from a room file', async () => {
    const file = await saveAs(a, '#export-sealed');
    const hash = await hashOf(a);
    for (const page of [a, b, c]) await page.click('#toggle');
    const other = await tab('device=z', link, 'waiting');
    await upload(other, '#import-first', 'bad.swse', file.subarray(0, 200));
    await message(other, /解不開/);
    await upload(other, '#import-first', 'street.swse', file);
    await other.waitForSelector('#blocks button');
    await until('the same document', async () => (await hashOf(other)) === hash);
    await other.close();
    for (const page of [a, b, c]) await page.click('#toggle');
    await peers(a, 2);
  });

  // ---- paper ----
  const sheets = () =>
    a.evaluate(() =>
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
  const printed = async (button) => {
    await a.evaluate(() => (window.print = () => {}));
    await a.click('#print');
    const notice = await text(a, '#print-dialog');
    await a.click(button);
    await a.emulateMedia({ media: 'print', colorScheme: 'dark' });
    return notice;
  };
  const toPdf = async () => {
    const pdf = await a.pdf({ preferCSSPageSize: true, printBackground: true });
    await a.emulateMedia({ media: null, colorScheme: null });
    return pdf;
  };
  /** Reads the code from a picture of the page as it prints. */
  const scan = async () => {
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
    await a.fill('#title', '中山路一段');
    await a.press('#title', 'Enter');
    await settled(a);
    const notice = await printed('#print-qr');
    assert.match(notice, /QR Code 含有房間金鑰[^]*任何人都能讀、改、刪/);
    assert.match(notice, /5 則留言都印得下/);
    for (const sheet of await sheets()) {
      assert.deepEqual(sheet, { fits: true, paper: 'rgb(255, 255, 255)', ink: 'rgb(0, 0, 0)' });
    }
    assert.equal(await a.locator('#screen').isVisible(), false);
    const paper = await text(a, '#proposal');
    for (const part of ['中山路一段', '改造前（現況）', '改造後：公車優先', '每小時運人量', '「公車優先」勝出', 'A 離線寫的', '估算']) {
      assert.ok(paper.includes(part), part);
    }
    assert.ok(!paper.includes(link.split('key=')[1]), 'the key is only in the code');
    assert.equal(await scan(), `${origin}/${link}`);
    await shot(a, 'print-dark-mode', { fullPage: true });
    const pdf = await toPdf();
    assert.equal(pages(pdf), 2);
    if (SHOTS) await writeFile(join(SHOTS, 'proposal.pdf'), pdf);
  });

  await check('without the QR code there is none, and the browser’s own print menu adds none', async () => {
    await printed('#print-plain');
    assert.equal(await a.locator('.qr').count(), 0);
    assert.equal(pages(await toPdf()), 2);
    await until('a cleared proposal', async () => (await a.locator('.sheet').count()) === 0);
    await a.evaluate(() => dispatchEvent(new Event('beforeprint')));
    assert.equal(await a.locator('.sheet').count(), 2);
    assert.equal(await a.locator('.qr').count(), 0);
    await a.evaluate(() => dispatchEvent(new Event('afterprint')));
  });

  await check('with every warning and far too many pins it is still two pages, and says what is missing', async () => {
    // Clicks in a tab behind another one wait for its throttled frames.
    await a.bringToFront();
    await plan(a, '現況').click();
    const narrow = { format: 'street-workshop-section', version: 1, totalCm: 2000, segments: [] };
    const put = (kind, widthCm) => narrow.segments.push({ kind, widthCm });
    for (const [kind, width] of [['car', 280], ['sidewalk', 150], ['car', 280], ['bus-bay', 300], ['bus-lane', 300], ['refuge', 100], ['car', 280], ['buffer', 30]]) put(kind, width);
    for (const name of ['現況', '公車優先']) {
      await plan(a, name).click();
      await upload(a, '#import-section', 'narrow.json', JSON.stringify(narrow));
      await message(a, /已用檔案取代/);
      await a.evaluate(() => (document.getElementById('message').textContent = ''));
    }
    assert.ok((await a.locator('#warnings li').count()) >= 6);
    const long = '這一段人行道被變電箱和機車佔滿，輪椅要繞到車道上。'.repeat(7);
    for (let i = 0; i < 40; i++) await addPin(a, `${i} ${long}`);
    const notice = await printed('#print-qr');
    const [, all, without, withQr] = /留言共 (\d+) 則。不印 QR Code 印得下前 (\d+) 則，印 QR Code 印得下前 (\d+) 則/.exec(notice).map(Number);
    assert.ok(all === 45 && withQr > 0 && withQr <= without && without < all, notice);
    assert.equal(await a.locator('#proposal .pins li').count(), withQr);
    assert.match(await text(a, '#proposal .more'), new RegExp(`另有 ${all - withQr} 則沒有印出來`));
    for (const sheet of await sheets()) assert.equal(sheet.fits, true);
    const pdf = await toPdf();
    assert.equal(pages(pdf), 2);
    if (SHOTS) await writeFile(join(SHOTS, 'proposal-full.pdf'), pdf);
    const list = (await saveAs(a, '#save-pins')).toString();
    assert.equal(list.trim().split('\n').length, all);
    assert.ok(list.includes(`39 ${long}`));
  });

  // ---- a phone ----
  await check('390 and 320 pixels: no sideways scrolling, the street on the first screen, touch works', async () => {
    const phone = await tab('device=phone');
    for (const width of [320, 390]) {
      await phone.setViewportSize({ width, height: 844 });
      await phone.waitForTimeout(150);
      const size = await phone.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(size[0] <= size[1], `${size}`);
      const street = await phone.locator('#street').boundingBox();
      assert.ok(street.y + street.height < 844 / 2, `street ends at ${street.y + street.height}`);
    }
    await block(phone, 2).tap();
    await phone.locator('#wider').tap();
    await until('a wider lane', async () => (await blocks(phone))[2] === '車道 3.6');
    const box = await block(phone, 1).boundingBox();
    const y = box.y + box.height / 2;
    const target = await block(phone, 4).boundingBox();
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

  await check('no page errors, console errors or dialogs', async () => {
    assert.deepEqual(problems, []);
  });
  if (SHOTS) {
    await c.bringToFront();
    await shot(c, 'desktop-1280', { fullPage: true });
  }
} finally {
  console.log(results.join('\n'));
  if (problems.length) console.log(`problems: ${JSON.stringify(problems.slice(0, 5))}`);
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
