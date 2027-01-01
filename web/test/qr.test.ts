import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignmentCentres, checkBytes, encodeQr, formatBits, layout, versionBits } from '../src/qr.ts';
import { readQr } from './qrread.ts';

test('matches published values of the standard', () => {
  // ISO/IEC 18004 annex I, "01234567" in version 1-M: data and check bytes.
  const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
  assert.deepEqual(checkBytes(data, 10), [0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
  // Annex C: level M with mask 101. Annex D: version 7.
  assert.equal(formatBits(5), 0b100000011001110);
  assert.equal(formatBits(0), 0b101010000010010);
  assert.equal(versionBits(7), 0b000111110010010100);
  assert.deepEqual(alignmentCentres(7), [6, 22, 38]);
  assert.deepEqual(alignmentCentres(14), [6, 26, 46, 66]);
  // Table 7: data bytes at level M.
  const capacity = (v: number) => layout(v).dataLengths.reduce((a, b) => a + b, 0);
  assert.deepEqual([1, 2, 5, 7, 10, 15, 20].map(capacity), [16, 28, 86, 124, 216, 415, 669]);
});

test('every length reads back, at each version boundary too', () => {
  for (const length of [0, 1, 14, 15, 26, 27, 84, 85, 122, 123, 180, 181, 213, 214, 400, 666]) {
    const text = 'x'.repeat(length);
    assert.equal(readQr(encodeQr(text)), text, `${length} bytes`);
  }
  assert.equal(readQr(encodeQr('街道改造')), '街道改造');
  assert.throws(() => encodeQr('x'.repeat(667)), RangeError);
});

test('a single wrong module is noticed by the reader used in the tests', () => {
  const grid = encodeQr('https://example.test/#room=1');
  grid[12]![12] = !grid[12]![12];
  assert.throws(() => readQr(grid), /damaged/);
});
