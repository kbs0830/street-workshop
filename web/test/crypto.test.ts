import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importKey, KIND, MAX_PLAIN, open, OVERHEAD, seal } from '../src/crypto.ts';
import { formatLink, newLink, parseLink } from '../src/link.ts';

const ROOM = 0x1122_3344_5566_7788n;
const ALL = Object.values(KIND);
const newKey = () => importKey(crypto.getRandomValues(new Uint8Array(32)));
const plain = new TextEncoder().encode('street');

test('a packet opens with the same key, room and expected kind', async () => {
  const key = await newKey();
  const packet = await seal(key, ROOM, KIND.update, plain);
  assert.equal(packet.length, plain.length + OVERHEAD);
  assert.deepEqual(await open(key, ROOM, packet, [KIND.update]), { kind: KIND.update, data: plain });
});

test('without the right key nothing of any kind opens', async () => {
  const [key, other] = [await newKey(), await newKey()];
  for (const kind of ALL) {
    assert.equal(await open(other, ROOM, await seal(key, ROOM, kind, plain), ALL), null);
  }
});

test('another room, an unexpected kind or a relabelled packet is refused', async () => {
  const key = await newKey();
  const packet = await seal(key, ROOM, KIND.update, plain);
  assert.equal(await open(key, ROOM + 1n, packet, ALL), null);
  assert.equal(await open(key, ROOM, packet, [KIND.have, KIND.file]), null);
  const relabelled = packet.slice();
  relabelled[5] = KIND.file;
  assert.equal(await open(key, ROOM, relabelled, ALL), null);
});

test('flipping any single byte, truncating or extending is refused', async () => {
  const key = await newKey();
  const packet = await seal(key, ROOM, KIND.update, plain);
  for (let i = 0; i < packet.length; i++) {
    const bad = packet.slice();
    bad[i]! ^= 1;
    assert.equal(await open(key, ROOM, bad, ALL), null, `byte ${i}`);
  }
  for (let n = 0; n < packet.length; n++) assert.equal(await open(key, ROOM, packet.slice(0, n), ALL), null);
  assert.equal(await open(key, ROOM, new Uint8Array([...packet, 0]), ALL), null);
});

test('sizes are limited on both sides', async () => {
  const key = await newKey();
  await assert.rejects(seal(key, ROOM, KIND.presence, new Uint8Array(MAX_PLAIN[KIND.presence] + 1)), RangeError);
  // A genuine packet of a bigger kind cannot pass as a small one.
  const big = await seal(key, ROOM, KIND.update, new Uint8Array(4096));
  assert.equal(await open(key, ROOM, big, [KIND.presence]), null);
});

test('every packet has its own IV', async () => {
  const key = await newKey();
  const ivs = new Set<string>();
  for (let i = 0; i < 2000; i++) ivs.add((await seal(key, ROOM, KIND.update, plain)).subarray(6, 18).join());
  assert.equal(ivs.size, 2000);
});

test('links round trip and bad ones are refused without echoing them', () => {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const room = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const link = formatLink(room, key);
  assert.deepEqual(parseLink(link), { room: 0x0102030405060708n, roomHex: '0102030405060708', key });
  assert.notEqual(newLink(), newLink());
  for (const bad of ['', '#', link.slice(0, -1), `${link}A`, link.replace('key=', 'k='), formatLink(new Uint8Array(8), key)]) {
    assert.equal(parseLink(bad), null);
  }
});
