// QR Code Model 2 encoder (ISO/IEC 18004): byte mode, error correction level M, versions
// 1 to 20 (up to 666 bytes). Written here so that the page needs no dependency and the room
// link, which contains the key, is never handed to a service. Checked in web/test/qr.test.ts.

const MAX_VERSION = 20;
// Level M, by version: error correction bytes per block, and number of blocks.
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];

export const MASKS: ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Product in GF(256) with the polynomial 0x11D. */
function multiply(a: number, b: number): number {
  let out = 0;
  for (let bit = 7; bit >= 0; bit--) {
    out = (out << 1) ^ ((out >> 7) * 0x11d);
    if ((b >> bit) & 1) out ^= a;
  }
  return out;
}

/** Reed–Solomon check bytes. */
export function checkBytes(data: readonly number[], count: number): number[] {
  // The generator polynomial, without its leading 1.
  const generator: number[] = Array.from({ length: count }, (_, i) => Number(i === count - 1));
  let root = 1;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) generator[j] = multiply(generator[j]!, root) ^ (generator[j + 1] ?? 0);
    root = multiply(root, 2);
  }
  const out: number[] = Array.from({ length: count }, () => 0);
  for (const byte of data) {
    const factor = byte ^ out.shift()!;
    out.push(0);
    for (let j = 0; j < count; j++) out[j]! ^= multiply(generator[j]!, factor);
  }
  return out;
}

/** The value followed by its BCH check bits. */
function withCheck(value: number, bits: number, polynomial: number): number {
  let rest = value;
  for (let i = 0; i < bits; i++) rest = (rest << 1) ^ ((rest >> (bits - 1)) * polynomial);
  return (value << bits) | rest;
}
/** 15 bits for level M, whose indicator is 00. */
export const formatBits = (mask: number): number => withCheck(mask, 10, 0x537) ^ 0x5412;
export const versionBits = (version: number): number => withCheck(version, 12, 0x1f25);

export function alignmentCentres(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const last = version * 4 + 10;
  return [6, ...Array.from({ length: count - 1 }, (_, i) => last - (count - 2 - i) * step)];
}

/** Modules left for data and error correction bytes. */
function rawModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const centres = Math.floor(version / 7) + 2;
    n -= (25 * centres - 10) * centres - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}
/** How the bytes of a version are laid out. Short blocks come first. */
export function layout(version: number): { dataLengths: number[]; check: number } {
  const blocks = BLOCKS[version]!;
  const check = ECC[version]!;
  const bytes = Math.floor(rawModules(version) / 8);
  const short = blocks - (bytes % blocks);
  const length = Math.floor(bytes / blocks) - check;
  return { dataLengths: Array.from({ length: blocks }, (_, i) => length + Number(i >= short)), check };
}
const countBits = (version: number) => (version < 10 ? 8 : 16);

function codewords(bytes: Uint8Array, version: number): number[] {
  const { dataLengths, check } = layout(version);
  const capacity = dataLengths.reduce((a, b) => a + b, 0);
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, countBits(version));
  bytes.forEach((b) => push(b, 8));
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(Number.parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  let from = 0;
  const blocks = dataLengths.map((n) => data.slice(from, (from += n)));
  const checks = blocks.map((b) => checkBytes(b, check));
  const out: number[] = [];
  for (const group of [blocks, checks]) {
    for (let i = 0; i < group.at(-1)!.length; i++) {
      for (const block of group) if (i < block.length) out.push(block[i]!);
    }
  }
  return out;
}

/** Modules with a fixed purpose: `true` dark, `false` light, `null` free for data. */
export function template(version: number): (boolean | null)[][] {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => Array.from({ length: size }, (): boolean | null => null));
  const set = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && c >= 0 && r < size && c < size) grid[r]![c] = dark;
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [r, c] of [[3, 3], [3, size - 4], [size - 4, 3]] as const) {
    for (let y = -4; y <= 4; y++) {
      for (let x = -4; x <= 4; x++) {
        const ring = Math.max(Math.abs(x), Math.abs(y));
        set(r + y, c + x, ring !== 2 && ring !== 4);
      }
    }
  }
  const centres = alignmentCentres(version);
  const last = centres.at(-1);
  for (const r of centres) {
    for (const c of centres) {
      if ((r === 6 && (c === 6 || c === last)) || (r === last && c === 6)) continue;
      for (let y = -2; y <= 2; y++) {
        for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
      }
    }
  }
  // Reserved here, filled in by `drawFormat`.
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      set(8, i, false);
      set(i, 8, false);
    }
    if (i < 8) {
      set(8, size - 1 - i, false);
      set(size - 1 - i, 8, i === 7);
    }
  }
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >> i) & 1) === 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), dark);
      set(size - 11 + (i % 3), Math.floor(i / 3), dark);
    }
  }
  return grid;
}

/** Free modules in the order the bits are written: two columns at a time, up then down. */
export function* dataPath(grid: (boolean | null)[][]): Generator<[row: number, col: number]> {
  const size = grid.length;
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [right, right - 1]) if (grid[r]![c] === null) yield [r, c];
    }
    up = !up;
  }
}

/** Positions of format bit `i` (0 is the least significant) in both copies. */
export function formatPlaces(i: number, size: number): [[number, number], [number, number]] {
  const first: [number, number] = i < 6 ? [i, 8] : i < 8 ? [i + 1, 8] : i === 8 ? [8, 7] : [8, 14 - i];
  return [first, i < 8 ? [8, size - 1 - i] : [size - 15 + i, 8]];
}

function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0;
  let dark = 0;
  const lines = [...grid, ...grid.map((_, c) => grid.map((row) => row[c]!))];
  for (const line of lines) {
    for (const run of line.map(Number).join('').match(/0+|1+/g)!) if (run.length >= 5) score += run.length - 2;
    const text = `0000${line.map(Number).join('')}0000`;
    for (const pattern of ['00001011101', '10111010000']) {
      for (let at = text.indexOf(pattern); at >= 0; at = text.indexOf(pattern, at + 1)) score += 40;
    }
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      dark += Number(grid[r]![c]);
      if (r && c && new Set([grid[r]![c], grid[r - 1]![c], grid[r]![c - 1], grid[r - 1]![c - 1]]).size === 1) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs((dark * 100) / size ** 2 - 50) / 5);
}

/** Rows of modules, `true` is dark, without the quiet zone. Throws if the text is too long. */
export function encodeQr(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  const fits = (v: number) =>
    4 + countBits(v) + bytes.length * 8 <= layout(v).dataLengths.reduce((a, b) => a + b, 0) * 8;
  while (!fits(version)) if (++version > MAX_VERSION) throw new RangeError('text too long for a QR code');
  const words = codewords(bytes, version);
  const fixed = template(version);
  const path = [...dataPath(fixed)];
  let best: { grid: boolean[][]; score: number } | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const grid = fixed.map((row) => row.map(Boolean));
    path.forEach(([r, c], i) => {
      const bit = ((words[i >> 3] ?? 0) >> (7 - (i & 7))) & 1;
      grid[r]![c] = (bit === 1) !== MASKS[mask]!(r, c);
    });
    const bits = formatBits(mask);
    for (let i = 0; i < 15; i++) for (const [r, c] of formatPlaces(i, grid.length)) grid[r]![c] = ((bits >> i) & 1) === 1;
    const score = penalty(grid);
    if (!best || score < best.score) best = { grid, score };
  }
  return best!.grid;
}
