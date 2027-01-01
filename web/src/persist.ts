// IndexedDB. A room is a snapshot plus a log of the updates made since, all stored as sealed
// packets; the room key is never written here. Appending never replaces anything, so tabs
// sharing this storage cannot overwrite each other. Merging the log into a new snapshot is a
// compare-and-swap on the snapshot's revision.

import type { Bytes } from './types.ts';

export type Saved = { room: string; v: number; rev: number; data: Bytes };
export type Durability = 'default' | 'strict';
export type Stored = { record: Saved | undefined; log: { id: number; data: Bytes }[] };

export function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('rooms', { keyPath: 'room' });
      db.createObjectStore('log', { autoIncrement: true }).createIndex('room', 'room');
      db.createObjectStore('history', { keyPath: ['room', 'at'] });
      db.createObjectStore('broken', { autoIncrement: true });
    };
    request.onsuccess = () => {
      // Let a newer version of the page upgrade instead of blocking it.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

/** Resolves when the transaction has committed, not merely when the requests succeeded. */
function run<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => () => T,
  durability: Durability = 'default',
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode, { durability });
    const result = body(tx);
    tx.oncomplete = () => resolve(result());
    tx.onabort = () => reject(tx.error ?? new DOMException('aborted', 'AbortError'));
  });
}

export function load(db: IDBDatabase, room: string): Promise<Stored> {
  return run(db, ['rooms', 'log'], 'readonly', (tx) => {
    const record = tx.objectStore('rooms').get(room);
    const index = tx.objectStore('log').index('room');
    const [ids, entries] = [index.getAllKeys(room), index.getAll(room)];
    return () => ({
      record: record.result as Saved | undefined,
      log: (entries.result as { data: Bytes }[]).map((e, i) => ({ id: ids.result[i] as number, data: e.data })),
    });
  });
}

export function append(db: IDBDatabase, room: string, data: Bytes, durability: Durability): Promise<void> {
  return run(
    db,
    ['log'],
    'readwrite',
    (tx) => {
      tx.objectStore('log').add({ room, data });
      return () => {};
    },
    durability,
  );
}

/**
 * Replaces the snapshot and drops the log entries it covers, if the snapshot is still at
 * revision `expect`. Otherwise changes nothing and returns false.
 */
export function compact(
  db: IDBDatabase,
  room: string,
  expect: number,
  data: Bytes,
  covered: number[],
  durability: Durability,
): Promise<boolean> {
  return run(
    db,
    ['rooms', 'log'],
    'readwrite',
    (tx) => {
      const rooms = tx.objectStore('rooms');
      let replaced = false;
      const request = rooms.get(room);
      request.onsuccess = () => {
        if (((request.result as Saved | undefined)?.rev ?? 0) !== expect) return;
        rooms.put({ room, v: 1, rev: expect + 1, data } satisfies Saved);
        for (const id of covered) tx.objectStore('log').delete(id);
        replaced = true;
      };
      return () => replaced;
    },
    durability,
  );
}

const ofRoom = (room: string) => IDBKeyRange.bound([room, 0], [room, Number.MAX_SAFE_INTEGER]);

/** Adds a snapshot and drops the oldest beyond `keep`. */
export function addHistory(db: IDBDatabase, room: string, at: number, data: Bytes, keep: number): Promise<void> {
  return run(db, ['history'], 'readwrite', (tx) => {
    const store = tx.objectStore('history');
    store.put({ room, at, data });
    const keys = store.getAllKeys(ofRoom(room));
    keys.onsuccess = () => keys.result.slice(0, -keep).forEach((k) => store.delete(k));
    return () => {};
  });
}

export function listHistory(db: IDBDatabase, room: string): Promise<number[]> {
  return run(db, ['history'], 'readonly', (tx) => {
    const request = tx.objectStore('history').getAllKeys(ofRoom(room));
    return () => (request.result as [string, number][]).map((k) => k[1]);
  });
}

export function getHistory(db: IDBDatabase, room: string, at: number): Promise<Bytes | undefined> {
  return run(db, ['history'], 'readonly', (tx) => {
    const request = tx.objectStore('history').get([room, at]);
    return () => (request.result as { data: Bytes } | undefined)?.data;
  });
}

/** Moves an unreadable save out of the way instead of overwriting or deleting it. */
export function setAside(db: IDBDatabase, room: string): Promise<void> {
  return run(db, ['rooms', 'log', 'broken'], 'readwrite', (tx) => {
    const broken = tx.objectStore('broken');
    const rooms = tx.objectStore('rooms');
    const record = rooms.get(room);
    record.onsuccess = () => {
      if (record.result === undefined) return;
      broken.add(record.result);
      rooms.delete(room);
    };
    const log = tx.objectStore('log').index('room').openCursor(room);
    log.onsuccess = () => {
      const cursor = log.result;
      if (!cursor) return;
      broken.add(cursor.value);
      cursor.delete();
      cursor.continue();
    };
    return () => {};
  });
}
