// A data channel message has a size limit (256 KiB in Chrome), so packets travel in frames:
// message id (u32) | index (u16) | count (u16) | part. The channel is ordered and reliable.
import { MAX_PACKET } from './crypto.ts';
import type { Bytes } from './types.ts';

export const PART = 60_000;
const HEADER = 8;
const MAX_COUNT = Math.ceil(MAX_PACKET / PART);

export function split(packet: Bytes, id: number): Bytes[] {
  const count = Math.max(1, Math.ceil(packet.length / PART));
  return Array.from({ length: count }, (_, index) => {
    const part = packet.subarray(index * PART, (index + 1) * PART);
    const frame = new Uint8Array(HEADER + part.length);
    const view = new DataView(frame.buffer);
    view.setUint32(0, id >>> 0, true);
    view.setUint16(4, index, true);
    view.setUint16(6, count, true);
    frame.set(part, HEADER);
    return frame;
  });
}

export class Reassembler {
  #id = 0;
  #count = 0;
  #size = 0;
  #parts: Bytes[] = [];

  /** The packet once its last frame arrives; anything out of place drops the message. */
  push(frame: Bytes): Bytes | null {
    if (frame.length < HEADER || frame.length > HEADER + PART) return this.#reset();
    const view = new DataView(frame.buffer, frame.byteOffset);
    const [id, index, count] = [view.getUint32(0, true), view.getUint16(4, true), view.getUint16(6, true)];
    if (index === 0) {
      this.#reset();
      [this.#id, this.#count] = [id, count];
    }
    if (count < 1 || count > MAX_COUNT || id !== this.#id || count !== this.#count || index !== this.#parts.length) {
      return this.#reset();
    }
    this.#parts.push(frame.slice(HEADER));
    this.#size += frame.length - HEADER;
    if (this.#size > MAX_PACKET) return this.#reset();
    if (this.#parts.length < count) return null;
    const packet = new Uint8Array(this.#size);
    this.#parts.reduce((at, part) => (packet.set(part, at), at + part.length), 0);
    this.#reset();
    return packet;
  }

  #reset(): null {
    this.#parts = [];
    this.#size = 0;
    this.#count = 0;
    return null;
  }
}
