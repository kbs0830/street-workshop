// A test page for the sync engine, not the workshop interface (issue 3).
import { looksSealed, importKey, KIND, MAX_PACKET, open, seal } from './src/crypto.ts';
import type { Kind } from './src/crypto.ts';
import { newLink, parseLink } from './src/link.ts';
import { Mesh } from './src/mesh.ts';
import { addHistory, append, compact, getHistory, listHistory, load, openDb, setAside } from './src/persist.ts';
import { decodePresence, encodePresence, PresenceTable, throttle } from './src/presence.ts';
import { Saver } from './src/saver.ts';
import { EMPTY_UPDATE } from './src/types.ts';
import type { Bytes, Room, RoomClass } from './src/types.ts';

const KINDS = ['人行道', '車道', '自行車道', '公車道', '庇護島', '緩衝'];
const HISTORY_KEEP = 30;
// Updates appended to the log before they are folded into the snapshot.
const LOG_LIMIT = 64;
const REASONS: Record<string, string> = {
  TooLong: '文字太長',
  Full: '文件已滿',
  Frozen: '這一項已到版本上限，改不動',
  TooLarge: '超過大小上限',
  WrongRoom: '是另一個房間的資料',
  WrongLibrary: '不是這個版本的檔案',
  Corrupt: '內容損壞或版本不符',
  Truncated: '檔案不完整',
  BadHeader: '不是匯出檔',
  BadChecksum: '檔案損壞',
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const reason = (e: unknown) => {
  const name = e instanceof Error ? e.message : '';
  return REASONS[name] ?? '未知的錯誤';
};
const note = (line: string) => {
  const log = $('log');
  log.textContent = `${line}\n${log.textContent}`.split('\n').slice(0, 30).join('\n');
};
const banner = (id: 'save-error' | 'fatal', text: string) => {
  $(id).textContent = text;
  $(id).hidden = !text;
};
const random64 = () => crypto.getRandomValues(new BigUint64Array(1))[0]! >> 1n;
const state = (value: 'ready' | 'waiting' | 'broken' | 'badlink') => {
  document.body.dataset['state'] = value;
  $('waiting').hidden = value !== 'waiting';
};

const params = new URLSearchParams(location.search);
// Separate storage under one browser profile, to stand in for a second device.
const device = /^[a-z0-9]{1,16}$/.exec(params.get('device') ?? '')?.[0];
const dbName = device ? `street-workshop-${device}` : 'street-workshop';
const durability = params.get('durability') === 'strict' ? 'strict' : 'default';
const historyEvery = Number(params.get('historyMs') ?? 5000);

addEventListener('hashchange', () => location.reload());
// Without a fragment the page creates a room.
$('new-room').onclick = () => location.assign(location.pathname + location.search);

async function main(): Promise<void> {
  const creating = location.hash === '';
  if (creating) history.replaceState(null, '', newLink());
  const link = parseLink(location.hash);
  if (!link) {
    state('badlink');
    banner('fatal', '房間連結格式不對。請向分享的人要完整的連結，或開一個新房間。');
    return;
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
  let selected: string | null = null;
  // The version of the document that is on disk, `null` before the first snapshot.
  let onDisk: Bytes | null = null;
  let logged = 0;
  let lastHistory = 0;
  let rejected = 0;
  let hashRun = 0;

  let db: IDBDatabase | null = null;
  try {
    db = await openDb(dbName);
  } catch {
    banner('save-error', '這個瀏覽器不能寫入本機存檔，關掉分頁後修改會消失。請先匯出檔案。');
  }

  const presence = new PresenceTable();
  const myName = `參與者 #${1 + (crypto.getRandomValues(new Uint8Array(1))[0]! % 99)}`;
  let seq = 0;
  let pointer: { x: number | null; y: number | null } = { x: null, y: null };

  const mesh = new Mesh(key, room, roomHex, {
    open: (peer) => {
      // Tell the peer what we hold; it answers with what we are missing.
      mesh.send(KIND.have, doc ? doc.version() : new Uint8Array(0), peer);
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
      $('rejected').textContent = `收到 ${rejected} 個解不開的封包（金鑰不符或資料被改過），已丟棄。`;
    },
  });

  const saver = new Saver(writeDocument, (error) => {
    document.body.dataset['saved'] = saver.dirty ? 'no' : 'yes';
    if (!error) {
      if (db) banner('save-error', '');
    } else if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      banner('save-error', '瀏覽器儲存空間不足，最近的修改還沒寫進本機存檔。請匯出檔案，清出空間後再改一次。');
    } else if (error instanceof Error && (error.message === 'unreadable' || error.message === 'unmergeable')) {
      banner('save-error', '本機存檔解不開或併不進來，沒有覆寫它。最近的修改只在這個分頁，請匯出檔案。');
    } else {
      banner('save-error', '寫入本機存檔失敗，最近的修改只在這個分頁。請匯出檔案。');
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
        .then(showHistory, () => note('歷史快照寫不進去（不影響目前的存檔）'));
    }
  }

  /** Writes a snapshot that covers everything stored, including what other tabs stored. */
  async function foldLog(target: IDBDatabase): Promise<boolean> {
    const stored = await load(target, roomHex);
    for (const { data } of [...(stored.record ? [stored.record] : []), ...stored.log]) {
      const theirs = await open(key, room, data, [KIND.store]);
      if (!theirs) throw new Error('unreadable');
      const merged = merge(theirs.data, '另一個分頁的存檔');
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
  function merge(data: Bytes, from: string): boolean | null {
    const before = doc!.version();
    try {
      doc!.sync_import(data);
    } catch (error) {
      note(`${from}的變更併不進來：${reason(error)}`);
      return null;
    }
    const delta = doc!.export_since(before);
    if (delta.length === EMPTY_UPDATE) return false;
    if (from !== '對方') mesh.send(KIND.update, delta);
    return true;
  }

  function receive(peer: string, kind: Kind, data: Bytes): void {
    if (kind === KIND.presence) {
      const p = decodePresence(data);
      if (p && presence.update(peer, p, Date.now())) renderPresence();
    } else if (kind === KIND.have) {
      if (!doc) return;
      try {
        mesh.send(KIND.update, data.length ? doc.export_since(data) : doc.snapshot(), peer);
      } catch (error) {
        note(`回覆對方失敗：${reason(error)}`);
      }
    } else if (doc) {
      if (!merge(data, '對方')) return;
      render();
      save().catch(() => {});
    } else {
      try {
        const joined = Rooms.join(data, nodeId);
        // A live edit can arrive before the whole document: it has no room id yet.
        if (joined.room_id() !== room) return;
        doc = joined;
      } catch (error) {
        return note(`收到的文件打不開：${reason(error)}`);
      }
      state('ready');
      render();
      save().catch(() => {});
    }
  }

  /** One user action: apply, save, send, draw. A refused write changes nothing. */
  function edit(action: (d: Room) => void): void {
    if (!doc) return;
    const start = performance.now();
    const before = doc.version();
    try {
      action(doc);
    } catch (error) {
      note(`寫入失敗：${reason(error)}`);
      return;
    }
    const delta = doc.export_since(before);
    if (delta.length === EMPTY_UPDATE) return render();
    mesh.send(KIND.update, delta);
    if (db) {
      save().then(
        () => performance.measure('save', { start }),
        () => {},
      );
    }
    render();
  }

  const onSelected = (action: (d: Room, id: string, index: number) => void) => () =>
    edit((d) => {
      const index = d.visible_ids().indexOf(selected ?? '');
      if (index >= 0) action(d, selected!, index);
      else note('先點選一個積木');
    });

  const revert = (which: 'undo' | 'redo') => () =>
    edit((d) => {
      const before = d.view_text();
      const [applied, kept] = d[which]();
      if (applied === undefined) note(which === 'undo' ? '沒有可以撤銷的動作' : '沒有可以重做的動作');
      else if (d.view_text() === before) note('畫面沒有變化：這一項後來被別人改過，保留現在的內容');
      else if (kept) note(`${kept} 個欄位後來被改過，保留現在的值`);
    });

  const widen = (step: number) =>
    onSelected((d, id, index) => d.set_width(id, Math.max(0, d.visible_widths()[index]! + step)));

  $('add-car').onclick = () => edit((d) => d.add_segment(d.visible_ids().length, 1, 300));
  $('add-walk').onclick = () => edit((d) => d.add_segment(0, 0, 200));
  $('wider').onclick = widen(50);
  $('narrower').onclick = widen(-50);
  $('left').onclick = onSelected((d, id, index) => d.move_segment(id, Math.max(0, index - 1)));
  $('right').onclick = onSelected((d, id, index) => d.move_segment(id, index + 1));
  $('delete').onclick = onSelected((d, id) => d.delete_segment(id));
  $('undo').onclick = revert('undo');
  $('redo').onclick = revert('redo');
  $('add-note').onclick = () => edit((d) => d.add_note($<HTMLInputElement>('note').value));

  $('toggle').onclick = () => {
    if (mesh.online) mesh.stop();
    else mesh.start();
    render();
  };
  $('copy-link').onclick = () =>
    navigator.clipboard.writeText(location.href).then(
      () => note('已複製。拿到連結的人可以讀、改、刪全部內容。'),
      () => note('複製失敗，請直接複製網址列'),
    );

  function download(bytes: Bytes, name: string): void {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes]));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  $('export-sealed').onclick = async () => {
    if (!doc) return;
    try {
      download(await seal(key, room, KIND.file, doc.export_file()), 'street.swse');
    } catch (error) {
      note(`匯出失敗：${reason(error)}`);
    }
  };
  $('export-plain').onclick = () => {
    if (!doc) return;
    try {
      download(doc.export_file(), 'street.sws');
    } catch (error) {
      note(`匯出失敗：${reason(error)}`);
    }
  };
  $<HTMLInputElement>('import').onchange = async (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || !doc) return;
    if (file.size > MAX_PACKET) return note('匯入失敗：超過大小上限');
    let bytes: Bytes = new Uint8Array(await file.arrayBuffer());
    if (looksSealed(bytes)) {
      const opened = await open(key, room, bytes, [KIND.file]);
      if (!opened) return note('匯入失敗：解不開（不是這個房間的金鑰，或檔案損壞）');
      bytes = opened.data;
    }
    edit((d) => {
      d.import_file(bytes);
      note('已併入匯出檔');
    });
  };

  async function showHistory(): Promise<void> {
    if (!db) return;
    const times = await listHistory(db, roomHex);
    $('history').replaceChildren(
      ...times.reverse().map((at) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = new Date(at).toLocaleTimeString('zh-TW');
        button.onclick = async () => {
          const data = await getHistory(db!, roomHex, at);
          const opened = data && (await open(key, room, data, [KIND.store]));
          try {
            $('past').textContent = opened ? Rooms.join(opened.data, random64()).view_text() : '這一筆解不開';
          } catch {
            $('past').textContent = '這一筆解不開';
          }
        };
        return button;
      }),
    );
  }

  function announce(): void {
    mesh.send(KIND.presence, encodePresence({ name: myName, ...pointer, sel: selected, seq: ++seq }));
  }
  const announceSoon = throttle(announce, 100);
  const street = $('street');
  street.onpointermove = (e) => {
    const box = street.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    pointer = { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) };
    announceSoon();
  };
  street.onpointerleave = () => {
    pointer = { x: null, y: null };
    announceSoon();
  };
  setInterval(announce, 2000);
  setInterval(() => presence.expire(Date.now()) && renderPresence(), 1000);

  function renderPresence(): void {
    const here = presence.list();
    const text = (tag: string, content: string) => {
      const el = document.createElement(tag);
      el.textContent = content;
      return el;
    };
    $('cursors').replaceChildren(
      ...here
        .filter((p) => p.x !== null && p.y !== null)
        .map((p) => {
          const el = text('span', `▲ ${p.name}`);
          el.style.left = `${p.x! * 100}%`;
          el.style.top = `${p.y! * 100}%`;
          return el;
        }),
    );
    $('people').replaceChildren(
      ...here.map((p) => {
        const index = doc && p.sel ? doc.visible_ids().indexOf(p.sel) : -1;
        return text('li', index < 0 ? p.name : `${p.name}：第 ${index + 1} 塊`);
      }),
    );
  }

  let drawing = false;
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
    $('peers').textContent = mesh.online ? `連線中的分頁：${mesh.peers().length}` : '已斷線（修改照常存在本機）';
    document.body.dataset['peers'] = String(mesh.peers().length);
    $('toggle').textContent = mesh.online ? '斷線' : '重新連線';
    if (!doc) return;
    const ids = doc.visible_ids();
    const kinds = doc.visible_kinds();
    const widths = doc.visible_widths();
    $('segments').replaceChildren(
      ...ids.map((id, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `kind-${kinds[i]}`;
        button.style.flexGrow = String(widths[i]);
        button.textContent = `${KINDS[kinds[i]!]} ${widths[i]}`;
        button.setAttribute('aria-pressed', String(id === selected));
        button.onclick = () => {
          selected = id;
          announceSoon();
          render();
        };
        return button;
      }),
    );
    $('view').textContent = doc.view_text();
    $<HTMLButtonElement>('undo').disabled = !doc.can_undo();
    $<HTMLButtonElement>('redo').disabled = !doc.can_redo();
    renderPresence();
    const run = hashRun;
    crypto.subtle.digest('SHA-256', doc.snapshot()).then((digest) => {
      if (run !== hashRun) return;
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      $('hash').textContent = hex.slice(0, 16);
      document.body.dataset['hash'] = hex;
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
      banner('fatal', '這個房間在本機的存檔打不開：連結裡的金鑰不對，或存檔已損壞。存檔沒有被改動。');
      $('set-aside').hidden = false;
      $('set-aside').onclick = async () => {
        await setAside(db!, roomHex);
        location.reload();
      };
      return;
    }
    onDisk = doc.version();
    logged = stored.log.length;
    state('ready');
  } else if (creating) {
    // Built under a throwaway id, so the starting blocks are not on this session's undo list.
    const seed = Rooms.create(room, 2000, random64());
    seed.add_segment(0, 0, 200);
    seed.add_segment(1, 1, 300);
    seed.add_segment(2, 0, 200);
    doc = Rooms.join(seed.snapshot(), nodeId);
    state('ready');
    save().catch(() => {});
  } else {
    state('waiting');
  }
  mesh.start();
  render();
  showHistory().catch(() => {});
}

main().catch(() => {
  banner('fatal', '頁面啟動失敗。');
});
