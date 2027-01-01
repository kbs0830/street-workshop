// Cursors and selections. Never stored. Everything received is untrusted text: it is
// validated here and only ever shown with textContent.
import { t } from './i18n.ts';
import type { Bytes } from './types.ts';

export type Presence = {
  name: string;
  x: number | null;
  y: number | null;
  sel: string | null;
  seq: number;
};

const MAX_NAME = 24;

/** What goes over the wire is the same in every language; `shownName` translates it. */
export const anonymousName = (n: number): string => `參與者 #${n}`;
export function shownName(name: string): string {
  const n = /^參與者 #(\d{1,2})$/.exec(name)?.[1];
  return n ? t().participant(n) : name;
}

const unit = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && v >= 0 && v <= 1);

export function encodePresence(p: Presence): Bytes {
  return new TextEncoder().encode(JSON.stringify(p));
}

export function decodePresence(bytes: Bytes): Presence | null {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const { name, x, y, sel, seq } = v as Record<string, unknown>;
  if (typeof name !== 'string' || !unit(x) || !unit(y)) return null;
  if (!(sel === null || (typeof sel === 'string' && sel.length <= 128))) return null;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
  // Control and direction-override characters could disguise a name.
  const clean = [...name.replace(/[\p{Cc}\p{Cf}]/gu, '')].slice(0, MAX_NAME).join('');
  return clean ? { name: clean, x, y, sel, seq } : null;
}

/** Who is here. An entry goes away with its connection, or when its heartbeat stops. */
export class PresenceTable {
  #seen = new Map<string, { p: Presence; at: number }>();
  #ttl: number;
  #max: number;

  constructor(ttl = 6000, max = 32) {
    this.#ttl = ttl;
    this.#max = max;
  }

  /** False for an old or repeated message. */
  update(peer: string, p: Presence, now: number): boolean {
    const old = this.#seen.get(peer);
    if (old ? p.seq <= old.p.seq : this.#seen.size >= this.#max) return false;
    this.#seen.set(peer, { p, at: now });
    return true;
  }

  remove(peer: string): boolean {
    return this.#seen.delete(peer);
  }

  expire(now: number): boolean {
    let changed = false;
    for (const [peer, { at }] of this.#seen) {
      if (now - at > this.#ttl) changed = this.#seen.delete(peer);
    }
    return changed;
  }

  list(): Presence[] {
    return [...this.#seen.values()].map((e) => e.p);
  }
}

/** Runs `fn` at most once per `ms`, always ending with the latest call. */
export function throttle(fn: () => void, ms: number): () => void {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (timer !== undefined) return;
    const wait = last + ms - performance.now();
    const run = () => {
      timer = undefined;
      last = performance.now();
      fn();
    };
    if (wait <= 0) run();
    else timer = setTimeout(run, wait);
  };
}
