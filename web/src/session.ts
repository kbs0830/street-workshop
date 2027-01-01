// One room in one tab: the document, its saves, its encryption and its connections. What the
// page looks like is up to the hooks (docs/SYNC.md describes the rules kept here).
// `body` carries the state as data attributes: state, saved, peers and hash.
import { looksSealed, importKey, KIND, MAX_PACKET, open, seal } from './crypto.ts';
import type { Kind } from './crypto.ts';
import { t } from './i18n.ts';
import type { Text } from './i18n.ts';
import { newLink, parseLink } from './link.ts';
import { Mesh } from './mesh.ts';
import { addHistory, append, compact, getHistory, listHistory, load, openDb, setAside } from './persist.ts';
import { anonymousName, decodePresence, encodePresence, PresenceTable, throttle } from './presence.ts';
import type { Presence } from './presence.ts';
import { Saver } from './saver.ts';
import { EMPTY_UPDATE } from './types.ts';
import type { Bytes, Room, RoomClass } from './types.ts';

const HISTORY_KEEP = 30;
// Updates appended to the log before they are folded into the snapshot.
const LOG_LIMIT = 64;
// In front of the document in an unencrypted export (crates/street-core/src/file.rs).
const FILE_HEADER = 21;
const reason = (e: unknown) => {
  const name = e instanceof Error ? e.message : '';
  return t().reasons[name] ?? t().unknownReason;
};
const random64 = () => crypto.getRandomValues(new BigUint64Array(1))[0]! >> 1n;

export type Hooks = {
  /** Fills a new room. */
  seed: { totalCm: number; fill(room: Room): void };
  state(value: 'ready' | 'waiting' | 'broken' | 'badlink'): void;
  /** What went wrong with saving, `null` when it works again. */
  saveError(text: Text | null): void;
  /** The saved copy does not open. `aside` moves it away and reloads. */
  broken(text: Text, aside: () => Promise<void>): void;
  note(line: string): void;
  /** Packets dropped because the room key does not open them. */
  rejected(count: number): void;
  /** The document or the connections changed. */
  draw(): void;
  presence(): void;
  /** Somebody else changed the document: its rows before and after. */
  changed?(before: string[], after: string[]): void;
  history(times: number[]): void;
  fingerprint(hex: string): void;
};

const params = new URLSearchParams(location.search);
// Separate storage under one browser profile, to stand in for a second device.
const device = /^[a-z0-9]{1,16}$/.exec(params.get('device') ?? '')?.[0];
const dbName = device ? `street-workshop-${device}` : 'street-workshop';
const durability = params.get('durability') === 'strict' ? 'strict' : 'default';
const historyEvery = Number(params.get('historyMs') ?? 5000);

/** `null` if the address holds no valid room link. */
export async function startSession(hooks: Hooks) {
  const state = (value: Parameters<Hooks['state']>[0]) => {
    document.body.dataset['state'] = value;
    hooks.state(value);
  };
  const creating = location.hash === '';
  if (creating) history.replaceState(null, '', newLink());
  addEventListener('hashchange', () => location.reload());
  const link = parseLink(location.hash);
  if (!link) {
    state('badlink');
    return null;
  }
  const glueUrl = '/glue/custom/wasm_custom.js';
  const glue = await import(glueUrl);
  await glue.default({ module_or_path: new URL('/glue/custom/wasm_custom_bg.wasm', location.href) });
  const Rooms = glue.Room as RoomClass;
  const { room, roomHex } = link;
  const key = await importKey(link.key);
  link.key.fill(0);
  // A new node id on every open: a reused one could give two new items the same id.
  const nodeId = random64();

  let doc: Room | null = null;
  // The version of the document that is on disk, `null` before the first snapshot.
  let onDisk: Bytes | null = null;
  let logged = 0;
  let lastHistory = 0;
  let rejected = 0;
  let hashRun = 0;
  let drawing = false;

  let db: IDBDatabase | null = null;
  try {
    db = await openDb(dbName);
  } catch {
    hooks.saveError(() => t().noStorage);
  }

  const presence = new PresenceTable();
  const myName = anonymousName(1 + (crypto.getRandomValues(new Uint8Array(1))[0]! % 99));
  let seq = 0;
  let pointer: Pick<Presence, 'x' | 'y' | 'sel'> = { x: null, y: null, sel: null };

  const mesh = new Mesh(key, room, roomHex, {
    open: (peer) => {
      ask(peer);
      announce();
      render();
    },
    message: (peer, kind, data) => receive(peer, kind, data),
    close: (peer) => {
      presence.remove(peer);
      render();
    },
    rejected: () => {
      rejected += 1;
      hooks.rejected(rejected);
    },
  });

  const saver = new Saver(writeDocument, (error) => {
    document.body.dataset['saved'] = saver.dirty ? 'no' : 'yes';
    if (!error) {
      if (db) hooks.saveError(null);
    } else if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      hooks.saveError(() => t().storageFull);
    } else if (error instanceof Error && (error.message === 'unreadable' || error.message === 'unmergeable')) {
      hooks.saveError(() => t().storageUnreadable);
    } else {
      hooks.saveError(() => t().saveFailed);
    }
  });

  async function writeDocument(): Promise<void> {
    const target = db;
    if (!target || !doc) return;
    if (!onDisk) {
      // Another tab may replace the snapshot while this one is being sealed.
      while (!(await foldLog(target)));
    } else {
      const delta = doc.export_since(onDisk);
      if (delta.length === EMPTY_UPDATE) return;
      const version = doc.version();
      const sealed = await seal(key, room, KIND.store, delta);
      const start = performance.now();
      await append(target, roomHex, sealed, durability);
      performance.measure('transaction', { start });
      onDisk = version;
      if (++logged >= LOG_LIMIT) await foldLog(target);
    }
    if (Date.now() - lastHistory >= historyEvery) {
      const at = (lastHistory = Date.now());
      // Not awaited: the edit is already on disk, the timeline is extra.
      seal(key, room, KIND.store, doc.snapshot())
        .then((data) => addHistory(target, roomHex, at, data, HISTORY_KEEP))
        .then(showHistory, () => hooks.note(t().historyFailed));
    }
  }

  /** Writes a snapshot that covers everything stored, including what other tabs stored. */
  async function foldLog(target: IDBDatabase): Promise<boolean> {
    const stored = await load(target, roomHex);
    for (const { data } of [...(stored.record ? [stored.record] : []), ...stored.log]) {
      const theirs = await open(key, room, data, [KIND.store]);
      if (!theirs) throw new Error('unreadable');
      const merged = merge(theirs.data, 'store');
      // Writing now would drop whatever that copy holds.
      if (merged === null) throw new Error('unmergeable');
      if (merged) render();
    }
    const version = doc!.version();
    const sealed = await seal(key, room, KIND.store, doc!.snapshot());
    const covered = stored.log.map((e) => e.id);
    if (!(await compact(target, roomHex, stored.record?.rev ?? 0, sealed, covered, durability))) return false;
    onDisk = version;
    logged = 0;
    return true;
  }

  const save = () => {
    document.body.dataset['saved'] = 'no';
    return saver.request();
  };

  /**
   * Merges state from elsewhere and passes what was new on to the peers.
   * True if something was new, `null` if it could not be merged.
   */
  function merge(data: Bytes, from: 'peer' | 'store'): boolean | null {
    const shown = doc!.rows();
    const before = doc!.version();
    try {
      doc!.sync_import(data);
    } catch (error) {
      hooks.note(t().notMerged(from, reason(error)));
      return null;
    }
    const delta = doc!.export_since(before);
    if (delta.length === EMPTY_UPDATE) return false;
    if (from === 'store') mesh.send(KIND.update, delta);
    hooks.changed?.(shown, doc!.rows());
    return true;
  }

  function receive(peer: string, kind: Kind, data: Bytes): void {
    if (kind === KIND.presence) {
      const p = decodePresence(data);
      if (p && presence.update(peer, p, Date.now())) hooks.presence();
    } else if (kind === KIND.have) {
      if (!doc) return;
      try {
        const missing = data.length ? doc.export_since(data) : doc.snapshot();
        if (missing.length > EMPTY_UPDATE) mesh.send(KIND.update, missing, peer);
      } catch (error) {
        hooks.note(t().answerFailed(reason(error)));
      }
    } else if (doc) {
      if (!merge(data, 'peer')) return;
      render();
      save().catch(() => {});
    } else {
      try {
        const joined = Rooms.join(data, nodeId);
        // A live edit can arrive before the whole document: it has no room id yet.
        if (joined.room_id() !== room) return;
        doc = joined;
      } catch (error) {
        return hooks.note(t().badDocument(reason(error)));
      }
      state('ready');
      render();
      save().catch(() => {});
    }
  }

  /** One user action: apply, save, send, draw. A refused write changes nothing and gives false. */
  function edit(action: (d: Room) => void): boolean {
    if (!doc) return false;
    const start = performance.now();
    const before = doc.version();
    try {
      action(doc);
    } catch (error) {
      hooks.note(t().writeFailed(reason(error)));
      return false;
    }
    const delta = doc.export_since(before);
    if (delta.length === EMPTY_UPDATE) {
      render();
      return true;
    }
    mesh.send(KIND.update, delta);
    if (db) {
      save().then(
        () => performance.measure('save', { start }),
        () => {},
      );
    }
    render();
    return true;
  }

  function revert(which: 'undo' | 'redo'): void {
    edit((d) => {
      const shown = () => [d.view_text(), ...d.rows()].join('\0');
      const before = shown();
      const [applied, kept] = d[which]();
      if (applied === undefined) hooks.note(which === 'undo' ? t().nothingToUndo : t().nothingToRedo);
      else if (shown() === before) hooks.note(t().noVisibleChange);
      else if (kept) hooks.note(t().fieldsKept(kept));
    });
  }

  async function exportFile(sealed: boolean): Promise<void> {
    if (!doc) return;
    try {
      const file = doc.export_file();
      if (sealed) download(await seal(key, room, KIND.file, file), 'street.swse');
      else download(file, 'street.sws');
    } catch (error) {
      hooks.note(t().exportFailed(reason(error)));
    }
  }

  async function importFile(file: File): Promise<void> {
    if (file.size > MAX_PACKET) return hooks.note(t().importFailed(t().reasons['TooLarge']!));
    let bytes: Bytes = new Uint8Array(await file.arrayBuffer());
    if (looksSealed(bytes)) {
      const opened = await open(key, room, bytes, [KIND.file]);
      if (!opened) return hooks.note(t().importFailed(t().wrongKey));
      bytes = opened.data;
    }
    if (doc) {
      edit((d) => {
        d.import_file(bytes);
        hooks.note(t().imported);
      });
      return;
    }
    // No document yet, so the file becomes it. A scratch room runs the checks of an import.
    try {
      Rooms.create(room, 300, random64()).import_file(bytes);
      doc = Rooms.join(bytes.slice(FILE_HEADER), nodeId);
    } catch (error) {
      return hooks.note(t().importFailed(reason(error)));
    }
    state('ready');
    mesh.send(KIND.update, doc.snapshot());
    render();
    save().catch(() => {});
  }

  async function showHistory(): Promise<void> {
    if (db) hooks.history((await listHistory(db, roomHex)).reverse());
  }

  /** An earlier state as text, `null` if that snapshot does not open. */
  async function past(at: number): Promise<string | null> {
    const data = db && (await getHistory(db, roomHex, at));
    const opened = data && (await open(key, room, data, [KIND.store]));
    try {
      return opened ? Rooms.join(opened.data, random64()).view_text() : null;
    } catch {
      return null;
    }
  }

  /** Tells one peer, or all, what we hold; they answer with what we are missing. */
  function ask(peer?: string): void {
    mesh.send(KIND.have, doc ? doc.version() : new Uint8Array(0), peer);
  }
  function announce(): void {
    mesh.send(KIND.presence, encodePresence({ name: myName, ...pointer, seq: ++seq }));
  }
  const announceSoon = throttle(announce, 100);
  setInterval(() => {
    announce();
    // An edit goes only to the tabs its author is connected to. If the author leaves before
    // reaching everyone, the others get it from each other here.
    ask();
  }, 2000);
  setInterval(() => presence.expire(Date.now()) && hooks.presence(), 1000);

  /** Drawn in a later task, so that a save is already under way before the page lays out. */
  function render(): void {
    // Removed at once, so that a fingerprint on the page is never that of an older document.
    delete document.body.dataset['hash'];
    hashRun += 1;
    if (drawing) return;
    drawing = true;
    setTimeout(() => {
      drawing = false;
      draw();
    }, 0);
  }

  function draw(): void {
    document.body.dataset['peers'] = String(mesh.peers().length);
    hooks.draw();
    if (!doc) return;
    const run = hashRun;
    crypto.subtle.digest('SHA-256', doc.snapshot()).then((digest) => {
      if (run !== hashRun) return;
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      document.body.dataset['hash'] = hex;
      hooks.fingerprint(hex);
    });
  }

  addEventListener('beforeunload', (e) => saver.dirty && db && e.preventDefault());
  addEventListener('pagehide', () => mesh.stop());
  addEventListener('pageshow', (e) => e.persisted && mesh.start());

  const stored = db ? await load(db, roomHex) : undefined;
  if (stored && (stored.record || stored.log.length)) {
    try {
      const plain = async (data: Bytes) => {
        const opened = await open(key, room, data, [KIND.store]);
        if (!opened) throw new Error('unreadable');
        return opened.data;
      };
      if (stored.record?.v !== 1) throw new Error('no snapshot');
      const loaded = Rooms.join(await plain(stored.record.data), nodeId);
      for (const { data } of stored.log) loaded.sync_import(await plain(data));
      if (loaded.room_id() === room) doc = loaded;
    } catch {
      doc = null;
    }
    if (!doc) {
      // Leave it alone: a wrong key must not cost anyone their copy.
      state('broken');
      hooks.broken(() => t().storedCopyBroken, async () => {
        await setAside(db!, roomHex);
        location.reload();
      });
      return null;
    }
    onDisk = doc.version();
    logged = stored.log.length;
    document.body.dataset['saved'] = 'yes';
    state('ready');
  } else if (creating) {
    // Built under a throwaway id, so the starting blocks are not on this session's undo list.
    const seed = Rooms.create(room, hooks.seed.totalCm, random64());
    hooks.seed.fill(seed);
    doc = Rooms.join(seed.snapshot(), nodeId);
    state('ready');
    save().catch(() => {});
  } else {
    state('waiting');
  }
  // The caller gets the session before the first drawing asks for it.
  setTimeout(() => {
    mesh.start();
    render();
    showHistory().catch(() => {});
  }, 0);

  return {
    /** Names this room in storage shared by all rooms of the browser. */
    storageName: `${dbName}-${roomHex}`,
    get doc() {
      return doc;
    },
    get online() {
      return mesh.online;
    },
    get peers() {
      return mesh.peers().length;
    },
    people: () => presence.list(),
    edit,
    revert,
    render,
    exportFile,
    importFile,
    past,
    toggle(): void {
      if (mesh.online) mesh.stop();
      else mesh.start();
      render();
    },
    /** Tells the others where the pointer is or what is selected. */
    point(change: Partial<typeof pointer>): void {
      pointer = { ...pointer, ...change };
      announceSoon();
    },
  };
}
export type Session = NonNullable<Awaited<ReturnType<typeof startSession>>>;

export function download(data: BlobPart, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data]));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
