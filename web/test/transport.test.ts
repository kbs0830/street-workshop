import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PART, Reassembler, split } from '../src/chunks.ts';
import { MAX_PACKET } from '../src/crypto.ts';
import { decodePresence, encodePresence, PresenceTable } from '../src/presence.ts';
import { Saver } from '../src/saver.ts';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);
const feed = (r: Reassembler, frames: Uint8Array<ArrayBuffer>[]) => frames.map((f) => r.push(f)).at(-1);

test('packets survive being split into frames', () => {
  const r = new Reassembler();
  for (const n of [0, 1, PART, PART + 1, MAX_PACKET]) {
    assert.deepEqual(feed(r, split(bytes(n), n)), bytes(n));
  }
});

test('frames that are missing, repeated, mixed or oversized give no packet', () => {
  const [a, b] = [split(bytes(PART * 3), 1), split(bytes(PART * 3), 2)];
  for (const frames of [
    [a[0]!, a[2]!],
    [a[1]!, a[2]!],
    [a[0]!, a[1]!, a[1]!],
    [a[0]!, b[1]!, a[2]!],
    split(bytes(MAX_PACKET + PART), 3),
  ]) {
    assert.equal(feed(new Reassembler(), frames) ?? null, null);
  }
  // A broken message does not spoil the next one.
  const r = new Reassembler();
  r.push(a[0]!);
  assert.deepEqual(feed(r, b), bytes(PART * 3));
});

const p = { name: '參與者 #3', x: 0.5, y: 0, sel: '1-2', seq: 4 };

test('presence is validated as untrusted input', () => {
  assert.deepEqual(decodePresence(encodePresence(p)), p);
  const raw = (v: unknown) => decodePresence(new TextEncoder().encode(JSON.stringify(v)));
  assert.equal(raw({ ...p, name: 'a\u202e\u0007b' })?.name, 'ab');
  assert.equal(raw({ ...p, name: 'x'.repeat(999) })?.name.length, 24);
  // Markup stays text: the page only ever assigns it to textContent.
  assert.equal(raw({ ...p, name: '<img src=x>' })?.name, '<img src=x>');
  for (const bad of [null, 1, [], { ...p, name: '' }, { ...p, name: 5 }, { ...p, x: 2 }, { ...p, y: 'a' }, { ...p, sel: {} }, { ...p, seq: -1 }]) {
    assert.equal(raw(bad), null);
  }
  assert.equal(decodePresence(new Uint8Array([0xff, 0x7b])), null);
});

test('presence drops replays and goes away with silence or disconnection', () => {
  const t = new PresenceTable(1000, 2);
  assert.ok(t.update('a', p, 0));
  assert.ok(!t.update('a', p, 500));
  assert.ok(!t.update('a', { ...p, seq: 3 }, 500));
  assert.ok(t.update('b', p, 500));
  assert.ok(!t.update('c', p, 500), 'table is bounded');
  assert.ok(t.expire(1200));
  assert.equal(t.list().length, 1);
  assert.ok(t.remove('b'));
  assert.equal(t.list().length, 0);
});

test('saves are serialised, merged and stay dirty when they fail', async () => {
  let runs = 0;
  let running = 0;
  let fail = false;
  const saver = new Saver(
    async () => {
      assert.equal(++running, 1);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      runs++;
      if (fail) throw new Error('full');
    },
    () => {},
  );
  const first = saver.request();
  await new Promise((r) => setTimeout(r, 1));
  await Promise.all([first, saver.request(), saver.request(), saver.request()]);
  assert.equal(runs, 2);
  assert.ok(!saver.dirty);
  fail = true;
  await assert.rejects(saver.request(), /full/);
  assert.ok(saver.dirty);
  fail = false;
  await saver.request();
  assert.ok(!saver.dirty);
});
