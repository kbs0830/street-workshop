import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assess, crossing, peoplePerHour, seconds, WALKING } from '../src/metrics.ts';
import { candidates, clip, KIND_INDEX, KINDS, readModel } from '../src/model.ts';
import type { KindKey } from '../src/model.ts';
import { parseSection, writeSection } from '../src/sectionfile.ts';
import { tally } from '../src/tally.ts';
import type { RoomClass } from '../src/types.ts';

const glue = new URL('../../target/glue/custom/', import.meta.url);
const mod = await import(new URL('wasm_custom.js', glue).href);
await mod.default({ module_or_path: readFileSync(new URL('wasm_custom_bg.wasm', glue)) });
const Rooms = mod.Room as RoomClass;

const blocks = (...list: [KindKey, number][]) => list.map(([kind, width]) => ({ kind: KIND_INDEX[kind], width }));
const times = (n: number, ballot: string) => Array.from({ length: n }, () => ballot.split(''));

test('tally: a majority wins at once, otherwise the last place is transferred', () => {
  assert.deepEqual(tally(['A', 'B'], times(3, 'A')).winners, ['A']);
  // A leads, but C's voters prefer B.
  const { winners, rounds, ballots } = tally(['A', 'B', 'C'], [...times(4, 'A'), ...times(3, 'BC'), ...times(2, 'CB')]);
  assert.deepEqual([winners, ballots], [['B'], 9]);
  assert.deepEqual(rounds, [
    { counts: [['A', 4], ['B', 3], ['C', 2]], exhausted: 0, out: 'C' },
    { counts: [['A', 4], ['B', 5]], exhausted: 0, out: null },
  ]);
});

test('tally: exhausted ballots leave the majority base', () => {
  const { winners, rounds } = tally(['A', 'B', 'C'], [...times(4, 'A'), ...times(3, 'B'), ...times(2, 'C')]);
  assert.deepEqual(winners, ['A']);
  assert.equal(rounds.at(-1)!.exhausted, 2);
});

test('tally: ties are reported, never broken by list order', () => {
  assert.deepEqual(tally(['A', 'B'], [['A'], ['B']]).winners, ['A', 'B']);
  for (const plans of [['A', 'B', 'C'], ['C', 'B', 'A'], ['B', 'C', 'A']]) {
    // B and C tie for last. Dropping B elects C, dropping C elects B.
    const split = tally(plans, [...times(3, 'A'), ...times(2, 'BC'), ...times(2, 'CB')]);
    assert.deepEqual(split.winners.toSorted(), ['B', 'C']);
    assert.equal(split.rounds.length, 1);
    // Here the tie for last does not matter: A wins either way.
    const same = tally(plans, [...times(4, 'A'), ...times(2, 'BA'), ...times(2, 'CA')]);
    assert.deepEqual(same.winners, ['A']);
  }
});

test('tally: unknown plans are skipped and empty ballots are not counted', () => {
  const result = tally(['A', 'B'], [['gone', 'B'], ['gone'], [], ['B', 'A']]);
  assert.deepEqual([result.winners, result.ballots], [['B'], 2]);
  assert.deepEqual(tally(['A', 'B'], []), { ballots: 0, winners: [], rounds: [] });
});

test('people per hour reproduces the worked example of the guide', () => {
  // Global Street Design Guide, multimodal street: 2 sidewalks, bikes, bus and car at 3 m.
  const street = blocks(['sidewalk', 300], ['bike', 300], ['bus-lane', 300], ['car', 300], ['sidewalk', 300]);
  assert.equal(peoplePerHour(street), 30_100);
  // A wider car lane moves no more people; refuges, buffers and bays move none.
  assert.equal(peoplePerHour(blocks(['car', 400], ['refuge', 200], ['buffer', 100], ['bus-bay', 300])), 1_100);
});

test('crossing: kerb to kerb, split only by a refuge wide enough to wait on', () => {
  const wide = (refuge: number) =>
    blocks(['sidewalk', 250], ['buffer', 100], ['car', 600], ['refuge', refuge], ['car', 900], ['sidewalk', 250]);
  assert.deepEqual(crossing(wide(150)), { length: 1_650, longest: 900, stages: 2 });
  assert.deepEqual(crossing(wide(140)), { length: 1_640, longest: 1_640, stages: 1 });
  assert.equal(crossing(blocks(['sidewalk', 300])), null);
  assert.deepEqual([seconds(900, WALKING.usual), seconds(900, WALKING.school)], [9, 12]);
});

test('warnings follow the thresholds of the design code', () => {
  const texts = (...list: [KindKey, number][]) => assess(blocks(...list)).warnings.map((w) => `${w.level} ${w.text}`);
  const sides: [KindKey, number] = ['sidewalk', 250];
  assert.deepEqual(texts(sides, ['car', 300], ['car', 300], sides), []);
  assert.match(texts(sides, ['car', 1_499], sides).join() || 'none', /none/);
  assert.match(texts(sides, ['car', 1_500], sides).join(), /宜 過街距離 15 公尺/);
  assert.match(texts(sides, ['car', 1_300], ['car', 1_200], sides).join(), /應 過街距離 25 公尺/);
  assert.match(texts(sides, ['car', 1_300], ['refuge', 140], ['car', 1_200], sides).join(), /應 .*宜 1 座庇護島/);
  assert.deepEqual(texts(sides, ['car', 1_300], ['refuge', 150], ['car', 1_200], sides), []);
  assert.match(texts(['car', 300], ['sidewalk', 200]).join(), /左側沒有人行道.*1 段人行道不到 2\.5/);
  assert.match(texts(sides, ['car', 280], ['bus-bay', 300], ['car', 300], sides).join(), /服務道路.*公車彎夾在車道中間/);
});

test('section files: round trip, and every defect refused with a reason', () => {
  const list = blocks(['sidewalk', 250], ['car', 300], ['bus-bay', 300]);
  const good = writeSection('方案 A', 2_000, list);
  assert.deepEqual(parseSection(good), { ok: true, name: '方案 A', total: 2_000, blocks: list });
  const file = JSON.parse(good);
  const bad: [unknown, RegExp][] = [
    [[], /不是本工具/],
    [null, /不是本工具/],
    [{ ...file, format: 'x' }, /不是本工具/],
    [{ ...file, version: 2 }, /版本/],
    [{ ...file, name: 7 }, /名稱/],
    [{ ...file, totalCm: '2000' }, /路寬/],
    [{ ...file, totalCm: 1e9 }, /路寬/],
    [{ ...file, totalCm: 800 }, /超過路寬/],
    [{ ...file, segments: {} }, /segments/],
    [{ ...file, segments: [] }, /segments/],
    [{ ...file, segments: Array(201).fill(file.segments[0]) }, /segments/],
    [{ ...file, segments: [null] }, /第 1 塊的種類/],
    [{ ...file, segments: [{ kind: '__proto__', widthCm: 300 }] }, /第 1 塊的種類/],
    [{ ...file, segments: [{ kind: 'car', widthCm: 279 }] }, /280～2000/],
    [{ ...file, segments: [{ kind: 'car', widthCm: 300.5 }] }, /280～2000/],
    [{ ...file, segments: [{ kind: 'car', widthCm: null }] }, /280～2000/],
  ];
  for (const [value, reason] of bad) {
    const result = parseSection(JSON.stringify(value));
    assert.ok(!result.ok && reason.test(result.error), JSON.stringify(result));
  }
  assert.equal(parseSection('{').ok, false);
});

test('the published schema lists the same kinds and limits as the code', () => {
  const schema = JSON.parse(readFileSync(new URL('../../docs/section.schema.json', import.meta.url), 'utf8'));
  const { items } = schema.properties.segments;
  assert.deepEqual(items.properties.kind.enum, KINDS.map((k) => k.key));
  const minimum = items.allOf.map((rule: any) => [rule.if.properties.kind.const, rule.then.properties.widthCm.minimum]);
  assert.deepEqual(minimum, KINDS.map((k) => [k.key, k.min]));
});

test('the model reads plans, pins and votes, whatever people type', () => {
  const room = Rooms.create(1n, 2_000, 5n);
  room.add_segment(0, KIND_INDEX.sidewalk, 250);
  const evil = 'x\npin\n<img src=x onerror=alert(1)>';
  const first = room.add_plan('方案', Uint8Array.of(1, 6), Uint32Array.of(300, 300));
  const second = room.add_plan('方案', new Uint8Array(), new Uint32Array());
  for (let i = 0; i < 4; i++) room.add_plan(`多的 ${i}`, new Uint8Array(), new Uint32Array());
  room.add_pin_in(first, 120, evil);
  room.add_pin_in('', undefined, '路口');
  room.vote('me', `${second},${first}`);
  room.vote('me', first);
  room.set_title('中山路');
  const model = readModel(room);
  assert.deepEqual([model.title, model.total, model.base.blocks.length], ['中山路', 2_000, 1]);
  assert.deepEqual(model.plans[0]!.blocks.map((b) => [b.kind, b.width]), [[1, 300], [6, 300]]);
  assert.deepEqual(model.plans.slice(0, 2).map((p) => p.name), ['方案', '方案（2）']);
  assert.equal(candidates(model).length, 4);
  assert.deepEqual(model.pins.map((p) => [p.plan, p.at, p.text]), [['', null, '路口'], [first, 120, evil]]);
  assert.deepEqual([...model.votes], [['me', [first]]]);
  // The core's own minimum widths are the ones the page shows.
  for (const [kind, { min }] of KINDS.entries()) {
    const id = room.add_segment_in(second, 0, kind, 0);
    assert.equal(readModel(room).plans[1]!.blocks[0]!.width, min);
    room.delete_segment(id);
  }
});

test('clip marks what it shortens', () => {
  assert.equal(clip('一二三', 3), '一二三');
  assert.equal(clip('一二三四', 3), '一二…');
});
