// The workshop page: one cross-section at a time on top, and under it the indicators, the
// pins, the vote and the printed proposal. Saving, encryption and syncing are in session.ts.
import { $, button, make, refill } from './src/dom.ts';
import { drawSection } from './src/drawing.ts';
import { assess, seconds, WALKING } from './src/metrics.ts';
import type { Metrics } from './src/metrics.ts';
import {
  candidates, clip, KIND_INDEX, KINDS, MAX_BLOCK, MAX_BLOCKS, MAX_PLANS, MAX_TOTAL, metres, MIN_TOTAL, readModel, sectionOf, used,
} from './src/model.ts';
import type { Block, Model, Section } from './src/model.ts';
import { buildProposal, peopleText, roundsTable, verdict } from './src/proposal.ts';
import { MAX_BYTES, parseSection, writeSection } from './src/sectionfile.ts';
import { download, startSession } from './src/session.ts';
import type { Session } from './src/session.ts';
import { tally } from './src/tally.ts';

const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
const STEP = 10;
// White text on any of these passes 4.5:1.
const PEOPLE = ['#8a1c4a', '#1f5f3f', '#5a3a8e', '#874a08', '#0b5a75', '#444444'];

let session: Session | null = null;
let model: Model | null = null;
/** The section on screen: a plan id, or '' for the street as it is today. */
let shown = '';
let selected: string | null = null;
let dragging = false;

let clearing: ReturnType<typeof setTimeout> | undefined;
function note(text: string): void {
  $('message').textContent = text;
  clearTimeout(clearing);
  clearing = setTimeout(() => ($('message').textContent = ''), 10_000);
}
function banner(id: 'fatal' | 'save-error', text: string): void {
  $(id).textContent = text;
  $(id).hidden = !text;
}
function setValue(field: HTMLInputElement, value: string): void {
  // Never pull the text out from under somebody who is typing.
  if (document.activeElement !== field) field.value = value;
}

const current = (): Section => (model && sectionOf(model, shown)) ?? model!.base;
const chosenIndex = (): number => current().blocks.findIndex((b) => b.id === selected);
const room = (): number => model!.total - used(current().blocks);

function choose(id: string | null): void {
  selected = id;
  session?.point({ sel: id ?? `plan/${shown}` });
  draw();
}
function show(plan: string): void {
  shown = plan;
  pinAt = null;
  choose(null);
}

// ---- editing blocks ----

function setWidth(block: Block, wanted: number): void {
  const { min, label } = KINDS[block.kind]!;
  const most = Math.min(MAX_BLOCK, block.width + Math.max(0, room()));
  const width = Math.round(Math.min(most, Math.max(min, wanted)));
  if (wanted < min) note(`${label}最窄 ${metres(min)} 公尺。`);
  else if (wanted > most) {
    note(most === MAX_BLOCK ? `一塊最寬 ${metres(MAX_BLOCK)} 公尺。` : '路寬已經用完。先縮窄別的積木，或把路寬改大。');
  }
  if (width !== block.width) session!.edit((d) => d.set_width(block.id, width));
  else draw();
}
const withChosen = (action: (block: Block, index: number) => void) => {
  const index = chosenIndex();
  if (index >= 0) action(current().blocks[index]!, index);
};
const widen = (step: number) => withChosen((b) => setWidth(b, b.width + step));
const shift = (step: number) =>
  withChosen((b, i) => {
    const to = i + step;
    if (to >= 0 && to < current().blocks.length) session!.edit((d) => d.move_segment(b.id, to));
  });
function neighbour(step: number): void {
  const { blocks } = current();
  if (!blocks.length) return;
  const index = chosenIndex();
  const to = index < 0 ? (step > 0 ? 0 : blocks.length - 1) : Math.min(blocks.length - 1, Math.max(0, index + step));
  choose(blocks[to]!.id);
}
const remove = () =>
  withChosen((b, i) => {
    const { blocks } = current();
    const next = (blocks[i + 1] ?? blocks[i - 1])?.id ?? null;
    if (session!.edit((d) => d.delete_segment(b.id))) choose(next);
  });
function add(kind: number): void {
  const { label, min, usual } = KINDS[kind]!;
  const { blocks } = current();
  if (blocks.length >= MAX_BLOCKS) return note(`一個斷面最多 ${MAX_BLOCKS} 塊。`);
  if (room() < min) {
    return note(`剩 ${metres(Math.max(0, room()))} 公尺，放不下${label}（最窄 ${metres(min)} 公尺）。先縮窄別的積木，或把路寬改大。`);
  }
  const index = chosenIndex();
  const at = index < 0 ? blocks.length : index + 1;
  let id = '';
  if (session!.edit((d) => (id = d.add_segment_in(shown, at, kind, Math.min(usual, room()))))) choose(id);
}

function onBlockKey(event: KeyboardEvent, block: Block): void {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  // Keys act on the block that has the focus, whatever was selected before.
  if (!['Tab', 'Shift', 'Enter', ' '].includes(event.key)) selected = block.id;
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (step !== undefined) {
    if (event.shiftKey) shift(step);
    else {
      neighbour(step);
      blockButton(selected)?.focus();
    }
  } else if (event.key === '+' || event.key === '=') widen(STEP);
  else if (event.key === '-') widen(-STEP);
  else if (event.key === 'Delete' || event.key === 'Backspace') {
    remove();
    blockButton(selected)?.focus();
  } else return;
  event.preventDefault();
}
const blockButton = (id: string | null) =>
  [...$('blocks').querySelectorAll<HTMLElement>('button')].find((b) => b.dataset['key'] === id);

/** Centimetres from the left edge of the street under the pointer. */
function placeOf(event: PointerEvent | MouseEvent): number {
  const box = $('blocks').getBoundingClientRect();
  return Math.min(model!.total, Math.max(0, ((event.clientX - box.left) / box.width) * model!.total));
}
function indexAt(cm: number): number {
  let left = 0;
  const { blocks } = current();
  const index = blocks.findIndex((b) => cm < (left += b.width));
  return index < 0 ? blocks.length - 1 : index;
}

/**
 * Follows the pointer until it is released; `end` gets false if the gesture was cancelled.
 * Nothing is redrawn meanwhile: a change by somebody else would pull the block away.
 */
function follow(start: PointerEvent, move: (e: PointerEvent) => void, end: (done: boolean) => void): void {
  const target = start.currentTarget as HTMLElement;
  target.setPointerCapture(start.pointerId);
  dragging = true;
  const stop = (done: boolean) => () => {
    target.onpointermove = target.onpointerup = target.onpointercancel = null;
    dragging = false;
    end(done);
    draw();
  };
  target.onpointermove = move;
  target.onpointerup = stop(true);
  target.onpointercancel = stop(false);
}

function dragBlock(start: PointerEvent, block: Block): void {
  if (start.button !== 0 || picking) return;
  const from = current().blocks.findIndex((b) => b.id === block.id);
  const self = start.currentTarget as HTMLElement;
  let to = from;
  let moved = false;
  follow(
    start,
    (e) => {
      moved ||= Math.abs(e.clientX - start.clientX) >= 8;
      if (!moved) return;
      to = indexAt(placeOf(e));
      self.classList.add('dragged');
      $('blocks').querySelectorAll('button').forEach((b, i) => b.classList.toggle('target', i === to && i !== from));
    },
    (done) => {
      if (!done) return;
      if (to !== from) session!.edit((d) => d.move_segment(block.id, to));
      // The redraw replaces the button before its click event, so select here.
      choose(block.id);
    },
  );
}

function dragWidth(start: PointerEvent, block: Block): void {
  start.stopPropagation();
  const { blocks } = current();
  const most = Math.min(MAX_BLOCK, block.width + Math.max(0, room()));
  const grabbed = placeOf(start);
  let width = block.width;
  follow(
    start,
    (e) => {
      const wanted = Math.round((block.width + placeOf(e) - grabbed) / STEP) * STEP;
      width = Math.min(most, Math.max(KINDS[block.kind]!.min, wanted));
      const preview = blocks.map((b) => (b.id === block.id ? { ...b, width } : b));
      drawPicture(preview);
      place(preview);
    },
    (done) => {
      if (done && width !== block.width) setWidth(block, width);
    },
  );
}

// ---- drawing the editor ----

function pinNumbers() {
  return model!.pins.map((p, i) => ({ ...p, number: i + 1 }));
}
function drawPicture(blocks: readonly Block[]): void {
  const section = current();
  $('picture').replaceChildren(
    drawSection(model!.total, blocks, {
      width: Math.max(240, $('street').clientWidth),
      label: `${section.name}的街道斷面`,
      pins: pinNumbers().filter((p) => p.plan === section.id),
    }),
  );
}
/** Lays the buttons over the picture. */
function place(blocks: readonly Block[]): void {
  const share = (cm: number) => `${(cm / model!.total) * 100}%`;
  let left = 0;
  const buttons = $('blocks').querySelectorAll<HTMLElement>('button');
  blocks.forEach((block, i) => {
    buttons[i]!.style.left = share(left);
    buttons[i]!.style.width = share(block.width);
    left += block.width;
    if (block.id === selected && $('handle')) $('handle').style.left = share(left);
  });
}

function drawBlocks(section: Section): void {
  const chosen = section.blocks.find((b) => b.id === selected);
  const buttons = section.blocks.map((block, i) => {
    const { label } = KINDS[block.kind]!;
    const el = button('', () => (picking ? undefined : choose(block.id)), {
      data: { key: block.id },
      attributes: {
        'aria-label': `第 ${i + 1} 塊，${label}，${metres(block.width)} 公尺`,
        'aria-pressed': String(block.id === selected),
      },
    });
    el.onkeydown = (e) => onBlockKey(e, block);
    el.onpointerdown = (e) => dragBlock(e, block);
    return el;
  });
  const extra: HTMLElement[] = [];
  if (chosen) {
    // The buttons − and ＋ below do the same for everyone who cannot drag.
    const handle = make('div', { attributes: { id: 'handle', 'aria-hidden': 'true' } });
    handle.onpointerdown = (e) => dragWidth(e, chosen);
    extra.push(handle);
  }
  refill($('blocks'), ...buttons, ...extra);
  place(section.blocks);
}

function drawPlans(): void {
  const names = [model!.base, ...model!.plans].map((section, i) => {
    const extra = i > MAX_PLANS ? '（超出名額）' : '';
    return button(clip(section.name, 30) + extra, () => show(section.id), {
      data: { key: `plan-${section.id}` },
      attributes: { 'aria-pressed': String(section.id === shown) },
    });
  });
  const more = button('＋ 新方案', addPlan, { data: { key: 'add-plan' }, attributes: { id: 'add-plan' } });
  more.disabled = model!.plans.length >= MAX_PLANS;
  refill($('plans'), ...names, more);
}
function addPlan(): void {
  const source = current();
  const names = new Set(model!.plans.map((p) => p.name));
  const name = [...'ABCDEFGH'].map((c) => `方案 ${c}`).find((n) => !names.has(n)) ?? '新方案';
  const { blocks } = source;
  let id = '';
  const done = session!.edit((d) => {
    id = d.add_plan(name, Uint8Array.from(blocks, (b) => b.kind), Uint32Array.from(blocks, (b) => b.width));
  });
  if (!done) return;
  model = readModel(session!.doc!);
  show(id);
  note(`已把「${clip(source.name, 30)}」複製成「${name}」，在這裡改不會動到原本的斷面。`);
}

function drawEditor(): void {
  const section = current();
  drawPlans();
  drawPicture(section.blocks);
  drawBlocks(section);
  const sum = used(section.blocks);
  $('budget').textContent = `路寬 ${metres(model!.total)} 公尺，已用 ${metres(sum)}，剩 ${metres(model!.total - sum)}`;

  const { overflow } = section;
  $('overflow').hidden = !overflow.length;
  if (overflow.length) {
    refill(
      $('overflow'),
      `有 ${overflow.length} 塊放不進路寬（多人同時加寬時會發生），目前沒有畫出來。把路寬改大，或 `,
      button('刪除放不下的積木', () => session!.edit((d) => overflow.forEach((b) => d.delete_segment(b.id))), { data: { key: 'overflow' } }),
    );
  }

  const index = chosenIndex();
  const block = section.blocks[index];
  $('chosen').textContent = block ? `${index + 1}. ${KINDS[block.kind]!.label}` : '先選一塊積木';
  for (const id of ['narrower', 'wider', 'left', 'right', 'delete', 'width']) input(id).disabled = !block;
  input('left').disabled ||= index === 0;
  input('right').disabled ||= index === section.blocks.length - 1;
  input('previous').disabled = input('next').disabled = !section.blocks.length;
  setValue(input('width'), block ? metres(block.width) : '');
  setValue(input('total'), metres(model!.total));
  setValue(input('title'), model!.title);
  $('plan-tools').hidden = shown === '';
  // The stored name, without the number that tells two equal names apart.
  setValue(input('plan-name'), section.name.replace(/（\d+）$/, ''));
  const { doc } = session!;
  input('undo').disabled = !doc!.can_undo();
  input('redo').disabled = !doc!.can_redo();
}

function drawMetrics(): void {
  const now = assess(current().blocks);
  const before = shown === '' ? null : assess(model!.base.blocks);
  const compare = (value: (m: Metrics) => string) => (before ? `現況 ${value(before)}` : '');
  const walk = (m: Metrics, speed: number) => (m.crossing ? `${seconds(m.crossing.longest, speed)} 秒` : '—');
  const cross = now.crossing;
  const route = !cross
    ? '沒有車道要過'
    : cross.stages > 1
      ? `分 ${cross.stages} 段，最長一段 ${metres(cross.longest)} 公尺`
      : `一次走完 ${metres(cross.length)} 公尺`;
  const items: [string, string, string[]][] = [
    ['每小時運人量上限', peopleText(now), ['各車道雙向合計', compare(peopleText)]],
    ['行人過街', walk(now, WALKING.usual), [route, compare((m) => walk(m, WALKING.usual))]],
    ['學童過街', walk(now, WALKING.school), ['以每秒 0.8 公尺計', compare((m) => walk(m, WALKING.school))]],
  ];
  $('metrics').replaceChildren(
    ...items.map(([name, value, more]) =>
      make('div', {}, make('dt', { text: name }), make('dd', { text: value }, ...more.filter(Boolean).map((text) => make('small', { text })))),
    ),
  );
  const { warnings } = now;
  $('warnings').replaceChildren(
    ...(warnings.length
      ? warnings.map((w) => make('li', {}, make('strong', { text: `${w.level}：` }), `${w.text}（${w.source}）`))
      : [make('li', { text: current().blocks.length ? '沒有觸發安全提醒。' : '加幾塊積木就會開始估算。' })]),
  );
}

// ---- pins ----

let picking = false;
/** A place picked on the picture, in cm. */
let pinAt: number | null = null;

function pick(on: boolean): void {
  picking = on;
  $('blocks').classList.toggle('picking', on);
  $('pin-pick').setAttribute('aria-pressed', String(on));
  if (on) $('street').scrollIntoView({ block: 'center' });
}

function drawPins(): void {
  const places: [string, string][] = [];
  if (pinAt !== null) places.push([String(pinAt), `左起 ${metres(pinAt)} 公尺`]);
  let left = 0;
  current().blocks.forEach((b, i) => {
    places.push([`block ${b.id} ${Math.round(left + b.width / 2)}`, `第 ${i + 1} 塊，${KINDS[b.kind]!.label}`]);
    left += b.width;
  });
  places.push(['junction', '路口']);
  const list = select('pin-place');
  // Rebuilding an open list would close it.
  if (JSON.stringify(places) !== list.dataset['places']) {
    const block = list.value.split(' ')[1];
    const keep = list.value;
    list.dataset['places'] = JSON.stringify(places);
    list.replaceChildren(...places.map(([value, text]) => make('option', { text, attributes: { value } })));
    const same = places.find(([value]) => value === keep || (block && value.split(' ')[1] === block));
    if (same && pinAt === null) list.value = same[0];
  }
  refill(
    $('pins'),
    ...pinNumbers().map((pin) => {
      const section = sectionOf(model!, pin.plan)!;
      const where = `${clip(section.name, 30)}，${pin.at === null ? '路口' : `左起 ${metres(pin.at)} 公尺`}`;
      return make(
        'li',
        {},
        make('span', { class: 'number', text: String(pin.number) }),
        make('span', { class: 'body' }, make('span', { class: 'where', text: where }), pin.text),
        button('刪除', () => session!.edit((d) => d.delete_pin(pin.id)), {
          data: { key: pin.id },
          attributes: { 'aria-label': `刪除第 ${pin.number} 則留言` },
        }),
      );
    }),
  );
  input('save-pins').disabled = !model!.pins.length;
}

function addPin(): void {
  const field = $<HTMLTextAreaElement>('pin-text');
  const text = field.value.trim();
  if (!text) {
    field.focus();
    return note('先寫下說明再插針。');
  }
  const value = select('pin-place').value;
  const at = value === 'junction' ? undefined : Number(value.split(' ').at(-1));
  if (!session!.edit((d) => d.add_pin_in(shown, at, text))) return;
  field.value = '';
  pinAt = null;
}

function savePins(): void {
  const lines = pinNumbers().map((p) => {
    const where = p.at === null ? '路口' : `左起 ${metres(p.at)} 公尺`;
    return `${p.number}. ${sectionOf(model!, p.plan)!.name}，${where}：${p.text}`;
  });
  download(`${lines.join('\n')}\n`, 'street-pins.txt');
}

// ---- voting ----

/** An anonymous id per room, kept in this browser. Losing it means being able to vote again. */
let voter = '';
function loadVoter(name: string): void {
  const fresh = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    voter = localStorage.getItem(`voter-${name}`) ?? '';
    if (!/^[0-9a-f]{16}$/.test(voter)) localStorage.setItem(`voter-${name}`, (voter = fresh()));
  } catch {
    voter = fresh();
    note('這個瀏覽器不能存匿名編號，重新整理後會被當成另一個人。');
  }
}

/** Choices not sent yet; `null` while the ballot shows the vote that counts. */
let draft: string[] | null = null;

function drawVote(): void {
  const plans = candidates(model!);
  const open = plans.length >= 2;
  const mine = (model!.votes.get(voter) ?? []).filter((id) => plans.some((p) => p.id === id));
  const ranking = (draft ?? mine).filter((id) => plans.some((p) => p.id === id));
  const nameOf = (id: string) => clip(plans.find((p) => p.id === id)!.name, 30);

  const extra = model!.plans.length - plans.length;
  $('vote-help').textContent = open
    ? `照喜歡的順序點方案，再點一次取消。不用全部排完。${extra ? `方案超過 ${MAX_PLANS} 個，後面 ${extra} 個不列入投票，請先刪到 ${MAX_PLANS} 個以內。` : ''}`
    : '要有 2 個以上的方案才能投票。用上面的「＋ 新方案」建立。';
  refill(
    $('ballot'),
    ...(open ? plans : []).map((plan) => {
      const rank = ranking.indexOf(plan.id);
      const el = button('', () => {
        draft = rank < 0 ? [...ranking, plan.id] : ranking.filter((id) => id !== plan.id);
        draw();
      }, { data: { key: plan.id }, attributes: { 'aria-pressed': String(rank >= 0) } });
      el.append(make('b', { text: rank < 0 ? '還沒排' : `第 ${rank + 1} 志願` }), clip(plan.name, 30));
      return el;
    }),
  );
  const same = ranking.join() === mine.join();
  input('cast').disabled = !open || same;
  input('cast').textContent = mine.length && !ranking.length ? '收回我的票' : mine.length ? '改投' : '送出投票';
  input('clear-ballot').disabled = !open || !ranking.length;
  const missing = plans.filter((p) => !mine.includes(p.id)).map((p) => `「${clip(p.name, 30)}」`);
  $('my-vote').textContent = !open
    ? ''
    : mine.length
      ? `你投的是：${mine.map(nameOf).join(' ＞ ')}。${missing.length ? `沒排到${missing.join('、')}。` : ''}${same ? '' : '上面的修改還沒送出。'}`
      : '你還沒投票。';

  const result = tally(plans.map((p) => p.id), model!.votes.values());
  $('verdict').textContent = open ? verdict(model!, result) : '還沒開始投票。';
  $('rounds').replaceChildren(...(open && result.rounds.length ? [roundsTable(model!, result)] : []));
}

function cast(): void {
  const ids = new Set(candidates(model!).map((p) => p.id));
  const ranking = (draft ?? []).filter((id) => ids.has(id));
  if (session!.edit((d) => d.vote(voter, ranking.join(',')))) draft = null;
}

// ---- other people ----

function drawPeople(): void {
  if (!session || !model) return;
  const colour = (name: string) => PEOPLE[[...name].reduce((sum, c) => sum + c.codePointAt(0)!, 0) % PEOPLE.length]!;
  const { blocks } = current();
  const tags: HTMLElement[] = [];
  const tag = (name: string, text: string, left: number, top: string, type: string) => {
    const el = make('span', { class: type, text });
    el.style.setProperty('--who', colour(name));
    el.style.left = `${Math.min(0.8, left) * 100}%`;
    el.style.top = top;
    tags.push(el);
  };
  const rows = new Map<string, number>();
  for (const { name, x, y, sel } of session.people()) {
    const index = blocks.findIndex((b) => b.id === sel);
    if (index >= 0) {
      const row = rows.get(sel!) ?? 0;
      rows.set(sel!, row + 1);
      tag(name, `${name} 編輯中`, used(blocks.slice(0, index)) / model.total, `${row * 1.375}rem`, 'editing');
    }
    // Somebody looking at another section points at something that is not here.
    if (x !== null && y !== null && (index >= 0 || sel === `plan/${shown}`)) tag(name, `▲ ${name}`, x, `${y * 90}%`, 'pointer');
  }
  $('cursors').replaceChildren(...tags);
}

// ---- files and printing ----

async function importSection(file: File): Promise<void> {
  if (file.size > MAX_BYTES) return note(`沒有匯入：檔案超過 ${MAX_BYTES / 1024} KB。`);
  const parsed = parseSection(await file.text());
  if (!parsed.ok) return note(`沒有匯入，房間沒有改變：${parsed.error}。`);
  const { blocks } = parsed;
  if (used(blocks) > model!.total) {
    return note(`沒有匯入，房間沒有改變：檔案的積木共 ${metres(used(blocks))} 公尺，這裡的路寬只有 ${metres(model!.total)} 公尺。先把路寬改大。`);
  }
  const done = session!.edit((d) =>
    d.replace_section(shown, Uint8Array.from(blocks, (b) => b.kind), Uint32Array.from(blocks, (b) => b.width)),
  );
  if (!done) return;
  choose(null);
  note(`已用檔案取代「${clip(current().name, 30)}」的積木，按「撤銷」可以還原。`);
}

const roomLink = () => location.origin + location.pathname + location.hash;
/** The winner, or the plan being looked at, or the first one. */
function planToPrint(): string | null {
  const plans = candidates(model!);
  const { winners } = tally(plans.map((p) => p.id), model!.votes.values());
  if (winners.length === 1) return winners[0]!;
  return shown || (plans[0]?.id ?? null);
}
let prepared = false;

function countPins(): void {
  const all = model!.pins.length;
  const plan = select('print-plan').value || null;
  const [without, withQr] = [null, roomLink()].map((link) => all - buildProposal($('proposal'), model!, plan, link));
  $('proposal').replaceChildren();
  $('print-pins').textContent =
    without === all && withQr === all
      ? `${all} 則留言都印得下。`
      : `留言共 ${all} 則。不印 QR Code 印得下前 ${without} 則，印 QR Code 印得下前 ${withQr} 則，紙上會註明還有幾則。要完整清單請用「下載全部留言」。`;
}
function askPrint(): void {
  const list = select('print-plan');
  list.replaceChildren(
    ...model!.plans.map((p) => make('option', { text: clip(p.name, 30), attributes: { value: p.id } })),
    ...(model!.plans.length ? [] : [make('option', { text: '還沒有方案，只印現況', attributes: { value: '' } })]),
  );
  list.value = planToPrint() ?? '';
  countPins();
  $<HTMLDialogElement>('print-dialog').showModal();
}
function print(withQr: boolean): void {
  buildProposal($('proposal'), model!, select('print-plan').value || null, withQr ? roomLink() : null);
  prepared = true;
  $<HTMLDialogElement>('print-dialog').close();
  window.print();
}
// Printing from the browser's menu skips the question about the QR code, so it gets none.
addEventListener('beforeprint', () => {
  if (model && !prepared) buildProposal($('proposal'), model, planToPrint(), null);
});
addEventListener('afterprint', () => {
  prepared = false;
  $('proposal').replaceChildren();
});

// ---- putting it together ----

function draw(): void {
  if (!session) return;
  $('peers').textContent = session.online ? `連線中的其他分頁：${session.peers}` : '已斷線，修改照常存在本機';
  $('toggle').textContent = session.online ? '斷線' : '重新連線';
  $('main').hidden = !session.doc;
  if (!session.doc || dragging) return;
  model = readModel(session.doc);
  if (!sectionOf(model, shown)) {
    shown = '';
    pinAt = null;
    note('這個方案被刪除了，已回到現況。');
  }
  if (selected && chosenIndex() < 0) selected = null;
  drawEditor();
  drawMetrics();
  drawPins();
  drawVote();
  drawPeople();
}

function wire(s: Session): void {
  const click = (id: string, action: () => void) => ($(id).onclick = action);
  click('narrower', () => widen(-STEP));
  click('wider', () => widen(STEP));
  click('left', () => shift(-1));
  click('right', () => shift(1));
  click('previous', () => neighbour(-1));
  click('next', () => neighbour(1));
  click('delete', remove);
  click('undo', () => s.revert('undo'));
  click('redo', () => s.revert('redo'));
  $('palette').replaceChildren(
    ...(['car', 'sidewalk', 'refuge', 'bike', 'bus-bay', 'bus-lane', 'buffer'] as const).map((key) =>
      button(KINDS[KIND_INDEX[key]]!.label, () => add(KIND_INDEX[key]), { data: { kind: key } }),
    ),
  );
  input('width').onchange = () => {
    const metresTyped = input('width').valueAsNumber;
    withChosen((b) => (Number.isFinite(metresTyped) ? setWidth(b, metresTyped * 100) : (input('width').value = metres(b.width))));
  };
  input('total').onchange = () => {
    const total = Math.round(input('total').valueAsNumber * 100);
    const least = Math.max(MIN_TOTAL, ...[model!.base, ...model!.plans].map((p) => used(p.blocks)));
    if (total >= least && total <= MAX_TOTAL) return void s.edit((d) => d.set_total(total));
    input('total').value = metres(model!.total);
    note(`路寬要在 ${metres(least)}～${metres(MAX_TOTAL)} 公尺之間（不能小於任何一個斷面已經用掉的寬度）。`);
  };
  input('title').onchange = () => s.edit((d) => d.set_title(input('title').value.trim()));
  input('plan-name').onchange = () => {
    const name = input('plan-name').value.trim();
    if (name) s.edit((d) => d.rename_plan(shown, name));
    else input('plan-name').value = current().name;
  };
  click('delete-plan', () => {
    const { name, id } = current();
    if (!s.edit((d) => d.delete_plan(id))) return;
    show('');
    note(`已刪除「${clip(name, 30)}」，它的插針也一起收起來，按「撤銷」可以還原。`);
  });

  click('add-pin', addPin);
  click('save-pins', savePins);
  click('pin-pick', () => pick(!picking));
  $('blocks').onclick = (e) => {
    if (!picking) return;
    pinAt = Math.round(placeOf(e) / STEP) * STEP;
    pick(false);
    draw();
    select('pin-place').value = String(pinAt);
    $('pin-text').focus();
  };
  select('pin-place').onchange = () => {
    if (select('pin-place').value !== String(pinAt)) pinAt = null;
  };
  click('cast', cast);
  click('clear-ballot', () => {
    draft = [];
    draw();
  });

  click('print', askPrint);
  select('print-plan').onchange = countPins;
  click('print-plain', () => print(false));
  click('print-qr', () => print(true));
  click('print-cancel', () => $<HTMLDialogElement>('print-dialog').close());
  click('copy-link', () =>
    navigator.clipboard.writeText(roomLink()).then(
      () => note('已複製。拿到連結的人都能讀、改、刪全部內容。'),
      () => note('複製失敗，請直接複製網址列。'),
    ),
  );
  click('export-section', () => {
    const { name, blocks } = current();
    download(writeSection(name.slice(0, 100), model!.total, blocks), 'street-section.json');
  });
  click('export-sealed', () => s.exportFile(true));
  click('export-plain', () => s.exportFile(false));
  click('toggle', () => s.toggle());
  const onFile = (id: string, action: (file: File) => Promise<void>) => {
    input(id).onchange = () => {
      const file = input(id).files?.[0];
      if (file) action(file).catch(() => note('檔案讀不進來。'));
      input(id).value = '';
    };
  };
  onFile('import-section', importSection);
  onFile('import', s.importFile);
  onFile('import-first', s.importFile);

  const street = $('street');
  street.onpointermove = (e) => {
    const box = street.getBoundingClientRect();
    const unit = (v: number) => Math.min(1, Math.max(0, v));
    s.point({ x: unit((e.clientX - box.left) / box.width), y: unit((e.clientY - box.top) / box.height) });
  };
  street.onpointerleave = () => s.point({ x: null, y: null });
  let width = street.clientWidth;
  new ResizeObserver(() => {
    if (street.clientWidth === width || !model || dragging) return;
    width = street.clientWidth;
    drawPicture(current().blocks);
  }).observe(street);
}

$('new-room').onclick = () => location.assign(location.pathname + location.search);

startSession({
  seed: {
    totalCm: 2_000,
    fill(room) {
      const start = [['sidewalk', 200], ['car', 350], ['car', 350], ['car', 350], ['car', 350], ['sidewalk', 200]] as const;
      start.forEach(([kind, width], i) => room.add_segment(i, KIND_INDEX[kind], width));
    },
  },
  state(value) {
    $('waiting').hidden = value !== 'waiting';
    if (value === 'badlink') banner('fatal', '房間連結格式不對。請向分享的人要完整的連結。');
  },
  saveError: (text) => banner('save-error', text),
  broken(text, aside) {
    banner('fatal', text);
    $('aside-row').hidden = false;
    $('set-aside').onclick = aside;
  },
  note,
  rejected(count) {
    $('rejected').textContent = `收到 ${count} 個解不開的封包（金鑰不符或資料被改過），已丟棄。`;
  },
  draw,
  presence: drawPeople,
  history: () => {},
  fingerprint: () => {},
}).then(
  (started) => {
    session = started;
    if (!started) return;
    loadVoter(started.storageName);
    started.point({ sel: 'plan/' });
    wire(started);
  },
  () => banner('fatal', '頁面啟動失敗。'),
);
