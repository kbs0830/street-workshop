import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { language, t, useLanguage } from '../src/i18n.ts';
import { assess } from '../src/metrics.ts';
import { KIND_INDEX, readModel } from '../src/model.ts';
import { News } from '../src/news.ts';
import { PAGE_EN } from '../src/pagetext.ts';
import { anonymousName, shownName } from '../src/presence.ts';
import { parseSection } from '../src/sectionfile.ts';

// Chinese characters and punctuation. The full-width plus on a button is a sign, not a word.
const HAN = /[\p{Script=Han}\u3000-\u303f\uff01-\uff0a\uff0c-\uffef]/u;
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
afterEach(() => useLanguage('zh-Hant-TW'));

test('the page starts in Chinese', () => {
  assert.equal(language(), 'zh-Hant-TW');
  assert.match(html, /<html lang="zh-Hant-TW">/);
  assert.equal(t().today, '現況');
});

test('every Chinese text in index.html is marked, and every mark has its English', () => {
  const marks = [...html.matchAll(/data-t(?:-label|-hint)?="([^"]+)"/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(marks)].toSorted(), Object.keys(PAGE_EN).toSorted());
  for (const [key, text] of Object.entries(PAGE_EN)) assert.ok(text && !HAN.test(text), key);
  const rest = html
    .replace(/(<[^>]* data-t="[^"]+"[^>]*>)[^<]*/g, '$1')
    .replace(/(?:aria-label="[^"]*"(?= data-t-label=)|placeholder="[^"]*"(?= data-t-hint=))/g, '');
  assert.deepEqual(rest.split('\n').filter((line) => HAN.test(line)), []);
});

test('no English text contains Chinese, whatever goes into it', () => {
  const walk = (value: unknown, path: string, language: string): void => {
    if (typeof value === 'function') {
      // An array of one digit reads as that digit, and is a list where a list is wanted.
      value = value(...Array.from({ length: 4 }, () => ['7']));
      walk(value, `${path}()`, language);
    } else if (typeof value === 'object' && value) {
      for (const [key, inner] of Object.entries(value)) walk(inner, `${path}.${key}`, language);
    } else {
      assert.ok(typeof value === 'string' && value.length > 0, path);
      assert.ok(!/undefined|NaN|\[object/.test(value), `${path}: ${value}`);
      if (language === 'en') assert.ok(!HAN.test(value), `${path}: ${value}`);
    }
  };
  walk(t(), 'zh', 'zh');
  useLanguage('en');
  walk(t(), 'en', 'en');
});

test('indicators, file errors and names follow the language', () => {
  const blocks = [{ kind: KIND_INDEX.car, width: 280 }, { kind: KIND_INDEX.sidewalk, width: 250 }];
  const file = JSON.stringify({ format: 'street-workshop-section', version: 1, totalCm: 800, segments: [{ kind: 'car', widthCm: 1 }] });
  const error = () => {
    const parsed = parseSection(file);
    return parsed.ok ? '' : parsed.error;
  };
  assert.equal(assess(blocks).warnings[0]!.text, '左側沒有人行道。');
  assert.match(error(), /第 1 塊（車道）/);
  useLanguage('en');
  const [first, second] = assess(blocks).warnings;
  assert.deepEqual(first, { level: 'Required', text: 'No sidewalk on the left.', source: 'Design Standards, ch. 6' });
  assert.match(second!.text, /^1 car lane is narrower/);
  assert.match(error(), /block 1 \(Car lane\)/);
  assert.equal(shownName(anonymousName(7)), 'Participant #7');
  // Somebody's own name is never translated.
  assert.equal(shownName('參與者 #7 號'), '參與者 #7 號');
});

// Rows as the core gives them: six cells each (crates/wasm_api.rs).
const street = (title: string) => ['street', '2000', title, '', '', ''];
const seg = (plan: string, id: string, width: number, kind = 1) => ['seg', plan, id, String(kind), String(width), ''];
const model = (...rows: string[][]) => readModel({ rows: () => rows.flat() });

test('the news about other people’s edits is one sentence, told once', () => {
  const news = new News();
  const start = model(street('a'), ['plan', 'p', '方案 A', '', '', ''], seg('', 's', 300), ['pin', 'x', '', '5', 'hi', '']);
  news.add(start, start);
  assert.equal(news.take(), '');
  const wider = model(street('a'), ['plan', 'p', '方案 A', '', '', ''], seg('', 's', 310), ['pin', 'x', '', '5', 'hi', '']);
  const more = model(street('a'), ['plan', 'p', '方案 A', '', '', ''], ['plan', 'q', '方案 B', '', '', ''], seg('', 's', 320), ['pin', 'y', '', '5', 'hi', ''], ['vote', 'v', 'p', '', '', '']);
  news.add(start, wider);
  news.add(wider, more);
  assert.equal(news.take(), '其他人：修改了「現況」的斷面；新增方案「方案 B」；新增 1 則留言；刪除 1 則留言；投票有更新。');
  assert.equal(news.take(), '');
  useLanguage('en');
  news.add(more, model(street('b'), ['plan', 'q', 'Bus first', '', '', ''], seg('', 's', 320), ['pin', 'y', '', '5', 'hi', ''], ['vote', 'v', 'p', '', '', '']));
  assert.equal(news.take(), 'Others: deleted “方案 A”; renamed a plan to “Bus first”; changed the street name or width.');
});
