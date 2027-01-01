// Phase 0 measurements. Usage: node bench/run.mjs loro|automerge|custom <bindgen-dir> <cargo-release-dir> size|merge|fuzz
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, gzipSync } from 'node:zlib';

const [lib, glueDir, releaseDir, task] = process.argv.slice(2);
const bindgen = readFileSync(join(glueDir, `wasm_${lib}_bg.wasm`));
const glue = pathToFileURL(resolve(glueDir, `wasm_${lib}.js`)).href;
let generation = 0;
// A fresh module instance each time: after a trap the old one cannot be trusted.
async function instantiate() {
  const mod = await import(`${glue}?${generation++}`);
  const wasm = await mod.default({ module_or_path: bindgen });
  return { Room: mod.Room, memory: wasm.memory };
}

function sizes() {
  const show = (name, data) => ({ name, raw: data.length, gzip: gzipSync(data, { level: 9 }).length });
  return [show('cargo', readFileSync(join(releaseDir, `wasm_${lib}.wasm`))), show('bindgen', bindgen)];
}

function scenario(Room, seed = 1n) {
  const base = Room.create(0x5eedn, 3000, 1n);
  for (let i = 0; i < 20; i++) base.add_segment(i, i % 6, 200);
  const baseState = base.snapshot();
  const baseVersion = base.version();
  const a = Room.join(baseState, 2n);
  const b = Room.join(baseState, 3n);
  a.random_edits(seed, 500);
  b.random_edits(seed + 1n, 500);
  return { aState: a.snapshot(), bUpdates: b.export_since(baseVersion) };
}

async function merge() {
  const { Room, memory } = await instantiate();
  const { aState, bUpdates } = scenario(Room);
  const times = [];
  let snapshot;
  let view;
  for (let run = -5; run < 20; run++) {
    const target = Room.join(aState, 4n);
    target.view_text();
    const start = performance.now();
    target.import(bUpdates);
    view = target.view_text();
    if (run >= 0) times.push(performance.now() - start);
    snapshot = target.snapshot();
    target.free();
  }
  times.sort((x, y) => x - y);
  return {
    medianMs: +((times[9] + times[10]) / 2).toFixed(2),
    minMs: +times[0].toFixed(2),
    maxMs: +times[19].toFixed(2),
    snapshot: snapshot.length,
    updates: bUpdates.length,
    segments: view.split('\n').filter((l) => l.startsWith('seg ')).length,
    memoryMiB: memory.buffer.byteLength / 2 ** 20,
  };
}

// Recompute each library's own checksums so mutations reach its parser.
function xxh32(data, seed) {
  const P = [0x9e3779b1, 0x85ebca77, 0xc2b2ae3d, 0x27d4eb2f, 0x165667b1];
  const rot = (x, r) => (x << r) | (x >>> (32 - r));
  const read = (i) => data.readUInt32LE(i);
  let i = 0;
  let h;
  if (data.length >= 16) {
    const v = [seed + P[0] + P[1], seed + P[1], seed, seed - P[0]].map((x) => x | 0);
    while (i + 16 <= data.length) {
      for (let k = 0; k < 4; k++, i += 4) v[k] = Math.imul(rot((v[k] + Math.imul(read(i), P[1])) | 0, 13), P[0]);
    }
    h = (rot(v[0], 1) + rot(v[1], 7) + rot(v[2], 12) + rot(v[3], 18)) | 0;
  } else h = (seed + P[4]) | 0;
  h = (h + data.length) | 0;
  for (; i + 4 <= data.length; i += 4) h = Math.imul(rot((h + Math.imul(read(i), P[2])) | 0, 17), P[3]);
  for (; i < data.length; i++) h = Math.imul(rot((h + Math.imul(data[i], P[4])) | 0, 11), P[0]);
  h = Math.imul(h ^ (h >>> 15), P[1]);
  h = Math.imul(h ^ (h >>> 13), P[2]);
  return (h ^ (h >>> 16)) >>> 0;
}

// Loro also checksums every block and the block index of the tables inside a snapshot.
function fixLoroTable(table) {
  const end = table.length - 4;
  if (end < 9 || table.toString('latin1', 0, 4) !== 'LORO') return;
  const metaAt = table.readUInt32LE(end);
  if (metaAt < 5 || metaAt + 8 > end) return;
  const offsets = [];
  let at = metaAt + 4;
  for (let n = table.readUInt32LE(metaAt); n > 0 && at + 7 <= end - 4; n--) {
    offsets.push(table.readUInt32LE(at));
    at += 4;
    at += 2 + table.readUInt16LE(at);
    const large = table[at++] & 0x80;
    if (!large && at + 2 <= end) at += 2 + table.readUInt16LE(at);
  }
  offsets.forEach((from, i) => {
    const to = offsets[i + 1] ?? metaAt;
    if (from + 4 <= to && to <= metaAt) table.writeUInt32LE(xxh32(table.subarray(from, to - 4), 0x4f524f4c), to - 4);
  });
  table.writeUInt32LE(xxh32(table.subarray(metaAt + 4, end - 4), 0x4f524f4c), end - 4);
}

function fixLibraryChecksum(payload) {
  const out = Buffer.from(payload);
  if (lib === 'custom') {
    if (out.length >= 4) out.writeUInt32LE(crc32(out.subarray(0, -4)), out.length - 4);
    return out;
  }
  if (lib === 'loro') {
    for (let at = 22; at + 4 <= out.length; ) {
      const next = at + 4 + out.readUInt32LE(at);
      fixLoroTable(out.subarray(at + 4, Math.min(next, out.length)));
      at = next;
    }
    if (out.length >= 22) out.writeUInt32LE(xxh32(out.subarray(20), 0x4f524f4c), 16);
    return out;
  }
  let at = 0;
  while (at + 10 <= out.length) {
    let i = at + 9;
    let length = 0;
    let shift = 1;
    while (i < out.length) {
      length += (out[i] & 0x7f) * shift;
      shift *= 128;
      if (!(out[i++] & 0x80)) break;
    }
    const end = Math.min(i + length, out.length);
    createHash('sha256').update(out.subarray(at + 8, end)).digest().copy(out, at + 4, 0, 4);
    at = end;
  }
  return out;
}

function withHeader(file, payload) {
  const header = Buffer.from(file.subarray(0, 21));
  header.writeUInt32LE(payload.length, 13);
  header.writeUInt32LE(crc32(payload), 17);
  return Buffer.concat([header, payload]);
}

async function fuzz() {
  let { Room, memory } = await instantiate();
  const { aState } = scenario(Room);
  const good = Buffer.from(Room.join(aState, 4n).export_file());
  const payload = good.subarray(21);
  if (!fixLibraryChecksum(payload).equals(payload)) throw new Error('checksum fix-up is wrong');
  if (lib === 'loro') {
    const tableEnd = 26 + payload.readUInt32LE(22);
    const metaAt = payload.readUInt32LE(tableEnd - 4) + 26;
    for (const at of [metaAt - 1, tableEnd - 5]) {
      const broken = Buffer.from(payload);
      broken[at] ^= 0xff;
      if (!fixLibraryChecksum(broken).equals(payload)) throw new Error('inner checksum fix-up is wrong');
    }
  }
  if (lib === 'automerge' || lib === 'custom') {
    const broken = Buffer.from(payload);
    broken[lib === 'custom' ? broken.length - 1 : 4] ^= 0xff;
    if (!fixLibraryChecksum(broken).equals(payload)) throw new Error('checksum fix-up is wrong');
  }
  let x = 0x12345678;
  const next = (n) => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % n;
  };
  const flip = (data) => {
    const out = Buffer.from(data);
    for (let i = 0, n = 1 + next(4); i < n; i++) out[next(out.length)] ^= 1 + next(255);
    return out;
  };
  const kinds = {
    truncatedFile: () => good.subarray(0, next(good.length)),
    flippedFile: () => flip(good),
    truncatedPayload: () => withHeader(good, fixLibraryChecksum(payload.subarray(0, next(payload.length)))),
    flippedFixed: () => withHeader(good, fixLibraryChecksum(flip(payload))),
    random: () => withHeader(good, Buffer.from(Array.from({ length: next(4096) }, () => next(256)))),
    oversize: () => Buffer.alloc(2 * 1024 * 1024 + 1 + next(1024)),
    // Added in round 2 for every candidate: a length or count field claiming 4 GiB.
    hugeLengths: () => {
      const out = Buffer.from(payload);
      out.writeUInt32LE(0xffffffff, next(out.length - 3));
      return withHeader(good, fixLibraryChecksum(out));
    },
  };
  const plan = [['truncatedFile', 200], ['flippedFile', 200], ['truncatedPayload', 300],
    ['flippedFixed', 1500], ['random', 200], ['oversize', 10], ['hugeLengths', 300]];
  const report = {};
  let peakMiB = 0;
  const trapMessages = new Set();
  const fresh = async () => {
    ({ Room, memory } = await instantiate());
    return Room.join(aState, 5n);
  };
  let room = await fresh();
  for (const [kind, count] of plan) {
    // `errors` names the rejection: "Corrupt" means the file header passed and the library parsed it.
    const tally = (report[kind] = { n: count, ok: 0, error: 0, trap: 0, errors: {} });
    for (let i = 0; i < count; i++) {
      const input = kinds[kind]();
      try {
        room.import_file(input);
        room.view_text();
        tally.ok++;
        // Start again from a clean document after accepting a mutated one.
        room = Room.join(aState, 5n);
      } catch (e) {
        if (e instanceof WebAssembly.RuntimeError || e instanceof RangeError || /recursive use|unsafe aliasing/.test(e.message)) {
          tally.trap++;
          trapMessages.add(`${e.constructor.name}: ${e.message}`.slice(0, 120));
          peakMiB = Math.max(peakMiB, memory.buffer.byteLength / 2 ** 20);
          room = await fresh();
        } else {
          tally.error++;
          tally.errors[e.message] = (tally.errors[e.message] ?? 0) + 1;
        }
      }
      peakMiB = Math.max(peakMiB, memory.buffer.byteLength / 2 ** 20);
    }
  }
  return { report, peakMiB, trapMessages: [...trapMessages] };
}

const result = task === 'size' ? sizes() : task === 'merge' ? await merge() : await fuzz();
console.log(JSON.stringify({ lib, task, result }));
