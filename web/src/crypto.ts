// AES-GCM 256 envelope for everything that leaves the page's memory (docs/SYNC.md section 2).
//
// packet = "SWE1" | version (1) | kind (1) | IV (12) | ciphertext and tag
// additional data = the first 6 bytes | room id (8, little endian)
import type { Bytes } from './types.ts';

export const KIND = { signal: 1, have: 2, update: 3, presence: 4, store: 5, file: 6 } as const;
export type Kind = (typeof KIND)[keyof typeof KIND];

const VERSION = 1;
const MAGIC = [0x53, 0x57, 0x45, 0x31];
const HEADER = 18;
const TAG = 16;
export const OVERHEAD = HEADER + TAG;
const DOCUMENT = 2 * 1024 * 1024;
export const MAX_PLAIN: Record<Kind, number> = {
  [KIND.signal]: 64 * 1024,
  [KIND.have]: 8 + 50_000 * 8,
  [KIND.update]: DOCUMENT,
  [KIND.presence]: 1024,
  [KIND.store]: DOCUMENT,
  [KIND.file]: DOCUMENT,
};
export const MAX_PACKET = DOCUMENT + OVERHEAD;

export function importKey(raw: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function additionalData(header: Bytes, room: bigint): Bytes {
  const out = new Uint8Array(14);
  out.set(header.subarray(0, 6));
  new DataView(out.buffer).setBigUint64(6, room, true);
  return out;
}

export async function seal(key: CryptoKey, room: bigint, kind: Kind, plain: Bytes): Promise<Bytes> {
  if (plain.length > MAX_PLAIN[kind]) throw new RangeError('message over the size limit');
  const header = new Uint8Array(HEADER);
  header.set([...MAGIC, VERSION, kind]);
  const iv = crypto.getRandomValues(header.subarray(6));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(header, room) },
    key,
    plain,
  );
  const out = new Uint8Array(HEADER + sealed.byteLength);
  out.set(header);
  out.set(new Uint8Array(sealed), HEADER);
  return out;
}

export function looksSealed(bytes: Bytes): boolean {
  return MAGIC.every((b, i) => bytes[i] === b);
}

/** `null` for anything that is not a whole, authentic packet of an expected kind. */
export async function open(
  key: CryptoKey,
  room: bigint,
  packet: Bytes,
  expect: readonly Kind[],
): Promise<{ kind: Kind; data: Bytes } | null> {
  if (packet.length < OVERHEAD || !looksSealed(packet) || packet[4] !== VERSION) return null;
  const kind = expect.find((k) => k === packet[5]);
  if (kind === undefined || packet.length > MAX_PLAIN[kind] + OVERHEAD) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: packet.subarray(6, HEADER), additionalData: additionalData(packet, room) },
      key,
      packet.subarray(HEADER),
    );
    return { kind, data: new Uint8Array(plain) };
  } catch {
    return null;
  }
}
