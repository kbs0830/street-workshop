// Reads a QR code back, for the tests: checks the format, every Reed–Solomon block and the
// padding-free payload. Placement comes from the encoder, so the fixed vectors in qr.test.ts
// and an outside reader (docs/WORKSHOP.md) are what tie it to the standard.
import { checkBytes, dataPath, formatBits, formatPlaces, layout, MASKS, template } from '../src/qr.ts';

export function readQr(grid: boolean[][]): string {
  const size = grid.length;
  const version = (size - 17) / 4;
  const formats = [0, 1].map((copy) => {
    let bits = 0;
    for (let i = 0; i < 15; i++) {
      const [r, c] = formatPlaces(i, size)[copy]!;
      bits |= Number(grid[r]![c]) << i;
    }
    return bits;
  });
  const mask = MASKS.findIndex((_, m) => formatBits(m) === formats[0]);
  if (mask < 0 || formats[0] !== formats[1]) throw new Error('bad format');
  const fixed = template(version);
  const bits = [...dataPath(fixed)].map(([r, c]) => Number(grid[r]![c] !== MASKS[mask]!(r, c)));
  const words: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) words.push(Number.parseInt(bits.slice(i, i + 8).join(''), 2));

  const { dataLengths, check } = layout(version);
  const blocks = dataLengths.map((): number[] => []);
  const checks = dataLengths.map((): number[] => []);
  let at = 0;
  for (let i = 0; i < Math.max(...dataLengths); i++) {
    blocks.forEach((b, n) => i < dataLengths[n]! && b.push(words[at++]!));
  }
  for (let i = 0; i < check; i++) checks.forEach((c) => c.push(words[at++]!));
  blocks.forEach((b, n) => {
    if (checkBytes(b, check).join() !== checks[n]!.join()) throw new Error(`block ${n} damaged`);
  });
  const stream = blocks.flat().map((b) => b.toString(2).padStart(8, '0')).join('');
  if (!stream.startsWith('0100')) throw new Error('not byte mode');
  const start = version < 10 ? 12 : 20;
  const length = Number.parseInt(stream.slice(4, start), 2);
  const bytes = Array.from({ length }, (_, i) => Number.parseInt(stream.slice(start + i * 8, start + i * 8 + 8), 2));
  return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
}

/** Samples a picture of a code: finds its edges, then the size of a module. */
export function sampleQr(width: number, height: number, dark: (x: number, y: number) => boolean): boolean[][] {
  const all = { left: width, top: height, right: 0, bottom: 0 };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!dark(x, y)) continue;
      all.left = Math.min(all.left, x);
      all.top = Math.min(all.top, y);
      all.right = Math.max(all.right, x + 1);
      all.bottom = Math.max(all.bottom, y + 1);
    }
  }
  const span = all.right - all.left;
  let finder = 0;
  while (dark(all.left + finder, all.top)) finder += 1;
  const size = Math.round(((span / (finder / 7)) - 17) / 4) * 4 + 17;
  const step = span / size;
  const at = (from: number, i: number) => Math.floor(from + (i + 0.5) * step);
  return Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => dark(at(all.left, c), at(all.top, r))),
  );
}
