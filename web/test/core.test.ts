// The real WASM core behind the real envelope. Needs `target/glue/custom` (see README).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { importKey, KIND, open, seal } from '../src/crypto.ts';
import type { Bytes, Room, RoomClass } from '../src/types.ts';

const glue = new URL('../../target/glue/custom/', import.meta.url);
const mod = await import(new URL('wasm_custom.js', glue).href);
await mod.default({ module_or_path: readFileSync(new URL('wasm_custom_bg.wasm', glue)) });
const Rooms = mod.Room as RoomClass;

const ROOM = 0xabcdn;
const newKey = () => importKey(crypto.getRandomValues(new Uint8Array(32)));
const pair = (): [Room, Room] => {
  const seed = Rooms.create(ROOM, 3000, 1n);
  seed.add_segment(0, 1, 300);
  return [Rooms.join(seed.snapshot(), 2n), Rooms.join(seed.snapshot(), 3n)];
};
/** Applies a packet the way the page does: nothing happens unless it opens. */
async function deliver(key: CryptoKey, to: Room, packet: Bytes): Promise<boolean> {
  const opened = await open(key, ROOM, packet, [KIND.update]);
  if (opened) to.sync_import(opened.data);
  return opened !== null;
}
const packet = (key: CryptoKey, from: Room) => seal(key, ROOM, KIND.update, from.snapshot());

test('offline edits converge through sealed packets, however often they arrive', async () => {
  const key = await newKey();
  const [a, b] = pair();
  a.add_segment(0, 0, 200);
  b.add_note('crossing');
  const [fromA, fromB] = [await packet(key, a), await packet(key, b)];
  for (const p of [fromB, fromB]) await deliver(key, a, p);
  await deliver(key, b, fromA);
  assert.deepEqual(a.snapshot(), b.snapshot());
  // Replaying an old packet after newer edits changes nothing.
  a.set_width(a.visible_ids()[0]!, 450);
  const before = a.snapshot();
  await deliver(key, a, fromB);
  assert.deepEqual(a.snapshot(), before);
});

test('a packet from someone without the key leaves the document alone', async () => {
  const [key, stranger] = [await newKey(), await newKey()];
  const [a, b] = pair();
  b.add_segment(0, 2, 200);
  const before = a.snapshot();
  assert.equal(await deliver(key, a, await packet(stranger, b)), false);
  assert.deepEqual(a.snapshot(), before);
});

test('an authentic update from another room is refused', () => {
  const [a] = pair();
  const other = Rooms.create(ROOM + 1n, 3000, 9n);
  const before = a.snapshot();
  assert.throws(() => a.sync_import(other.snapshot()), /WrongRoom/);
  assert.deepEqual(a.snapshot(), before);
});

test('undo takes back my edit and not the one made after it elsewhere', () => {
  const [a, b] = pair();
  const id = a.visible_ids()[0]!;
  a.set_width(id, 400);
  b.sync_import(a.snapshot());
  // B edits while A is away; A undoes without having seen it.
  b.set_width(id, 500);
  assert.equal(a.undo().length, 2);
  a.sync_import(b.snapshot());
  b.sync_import(a.snapshot());
  assert.deepEqual(a.snapshot(), b.snapshot());
  assert.deepEqual(Array.from(a.visible_widths()), [500]);
});
