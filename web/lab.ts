// A test page for the sync engine, not the workshop interface (that is app.ts).
import { kindName } from './src/model.ts';
import { startSession } from './src/session.ts';
import type { Session } from './src/session.ts';
import type { Room } from './src/types.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const note = (line: string) => {
  const log = $('log');
  log.textContent = `${line}\n${log.textContent}`.split('\n').slice(0, 30).join('\n');
};
const banner = (id: 'save-error' | 'fatal', text: string) => {
  $(id).textContent = text;
  $(id).hidden = !text;
};
// Without a fragment the page creates a room.
$('new-room').onclick = () => location.assign(location.pathname + location.search);

let session: Session | null = null;
let selected: string | null = null;

function wire(s: Session): void {
  const onSelected = (action: (d: Room, id: string, index: number) => void) => () =>
    s.edit((d) => {
      const index = d.visible_ids().indexOf(selected ?? '');
      if (index >= 0) action(d, selected!, index);
      else note('先點選一個積木');
    });
  const widen = (step: number) =>
    onSelected((d, id, index) => d.set_width(id, Math.max(0, d.visible_widths()[index]! + step)));

  $('add-car').onclick = () => s.edit((d) => d.add_segment(d.visible_ids().length, 1, 300));
  $('add-walk').onclick = () => s.edit((d) => d.add_segment(0, 0, 200));
  $('wider').onclick = widen(50);
  $('narrower').onclick = widen(-50);
  $('left').onclick = onSelected((d, id, index) => d.move_segment(id, Math.max(0, index - 1)));
  $('right').onclick = onSelected((d, id, index) => d.move_segment(id, index + 1));
  $('delete').onclick = onSelected((d, id) => d.delete_segment(id));
  $('undo').onclick = () => s.revert('undo');
  $('redo').onclick = () => s.revert('redo');
  $('add-note').onclick = () => s.edit((d) => d.add_note($<HTMLInputElement>('note').value));
  $('toggle').onclick = () => s.toggle();
  $('export-sealed').onclick = () => s.exportFile(true);
  $('export-plain').onclick = () => s.exportFile(false);

  const street = $('street');
  street.onpointermove = (e) => {
    const box = street.getBoundingClientRect();
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    s.point({ x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) });
  };
  street.onpointerleave = () => s.point({ x: null, y: null });
}

$('copy-link').onclick = () =>
  navigator.clipboard.writeText(location.href).then(
    () => note('已複製。拿到連結的人可以讀、改、刪全部內容。'),
    () => note('複製失敗，請直接複製網址列'),
  );
$<HTMLInputElement>('import').onchange = (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) session?.importFile(file);
  input.value = '';
};

function renderPresence(): void {
  const here = session?.people() ?? [];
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
      const doc = session?.doc;
      const index = doc && p.sel ? doc.visible_ids().indexOf(p.sel) : -1;
      return text('li', index < 0 ? p.name : `${p.name}：第 ${index + 1} 塊`);
    }),
  );
}

function draw(): void {
  if (!session) return;
  const { doc, online, peers } = session;
  $('peers').textContent = online ? `連線中的分頁：${peers}` : '已斷線（修改照常存在本機）';
  $('toggle').textContent = online ? '斷線' : '重新連線';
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
      button.textContent = `${kindName(kinds[i]!)} ${widths[i]}`;
      button.setAttribute('aria-pressed', String(id === selected));
      button.onclick = () => {
        selected = id;
        session?.point({ sel: id });
        session?.render();
      };
      return button;
    }),
  );
  $('view').textContent = doc.view_text();
  $<HTMLButtonElement>('undo').disabled = !doc.can_undo();
  $<HTMLButtonElement>('redo').disabled = !doc.can_redo();
  renderPresence();
}

startSession({
  seed: {
    totalCm: 2000,
    fill(room) {
      room.add_segment(0, 0, 200);
      room.add_segment(1, 1, 300);
      room.add_segment(2, 0, 200);
    },
  },
  state(value) {
    $('waiting').hidden = value !== 'waiting';
    if (value === 'badlink') {
      banner('fatal', '房間連結格式不對。請向分享的人要完整的連結，或開一個新房間。');
    }
  },
  saveError: (text) => banner('save-error', text?.() ?? ''),
  broken(text, aside) {
    banner('fatal', text());
    $('set-aside').hidden = false;
    $('set-aside').onclick = aside;
  },
  note,
  rejected(count) {
    $('rejected').textContent = `收到 ${count} 個解不開的封包（金鑰不符或資料被改過），已丟棄。`;
  },
  draw,
  presence: renderPresence,
  fingerprint(hex) {
    $('hash').textContent = hex.slice(0, 16);
  },
  history(times) {
    $('history').replaceChildren(
      ...times.map((at) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = new Date(at).toLocaleTimeString('zh-TW');
        button.onclick = async () => {
          $('past').textContent = (await session?.past(at)) ?? '這一筆解不開';
        };
        return button;
      }),
    );
  },
}).then(
  (started) => {
    session = started;
    if (started) wire(started);
  },
  () => banner('fatal', '頁面啟動失敗。'),
);
