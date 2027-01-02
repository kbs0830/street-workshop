// The workshop page: one cross-section at a time on top, and under it the indicators, the
// pins, the vote and the printed proposal. Saving, encryption and syncing are in session.ts.
import { $, button, make, refill, setText } from './src/dom.ts';
import { drawSection } from './src/drawing.ts';
import { language, saveLanguage, savedLanguage, t, translatePage, useLanguage } from './src/i18n.ts';
import type { Text } from './src/i18n.ts';
import { assess, WALKING } from './src/metrics.ts';
import type { Metrics } from './src/metrics.ts';
import {
  candidates, clip, KIND_INDEX, kindName, KINDS, MAX_BLOCK, MAX_BLOCKS, MAX_PLANS, MAX_TOTAL, metres, MIN_TOTAL, readModel, sectionOf, used,
} from './src/model.ts';
import type { Block, Model, Section } from './src/model.ts';
import { News } from './src/news.ts';
import { shownName, throttle } from './src/presence.ts';
import { buildProposal, peopleText, roundsTable, secondsText, verdict } from './src/proposal.ts';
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
const banners = new Map<'fatal' | 'save-error', Text | null>();
function banner(id: 'fatal' | 'save-error', text: Text | null): void {
  banners.set(id, text);
  setText(id, text?.() ?? '');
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
  const { min } = KINDS[block.kind]!;
  const most = Math.min(MAX_BLOCK, block.width + Math.max(0, room()));
  const width = Math.round(Math.min(most, Math.max(min, wanted)));
  if (wanted < min) note(t().tooNarrow(kindName(block.kind), metres(min)));
  else if (wanted > most) {
    note(most === MAX_BLOCK ? t().tooWide(metres(MAX_BLOCK)) : t().streetFull);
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
  const { min, usual } = KINDS[kind]!;
  const { blocks } = current();
  if (blocks.length >= MAX_BLOCKS) return note(t().tooManyBlocks(MAX_BLOCKS));
  if (room() < min) return note(t().noRoom(metres(Math.max(0, room())), kindName(kind), metres(min)));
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
      label: t().picture(section.name),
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
    const el = button('', () => (picking ? undefined : choose(block.id)), {
      data: { key: block.id },
      attributes: {
        'aria-label': t().block(i + 1, kindName(block.kind), metres(block.width)),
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
    const name = clip(section.name, 30);
    return button(i > MAX_PLANS ? t().extraPlan(name) : name, () => show(section.id), {
      data: { key: `plan-${section.id}` },
      attributes: { 'aria-pressed': String(section.id === shown) },
    });
  });
  const more = button(t().addPlan, addPlan, { data: { key: 'add-plan' }, attributes: { id: 'add-plan' } });
  more.disabled = model!.plans.length >= MAX_PLANS;
  refill($('plans'), ...names, more);
}
function addPlan(): void {
  const source = current();
  // A letter counts as taken in both languages: 方案 A next to Plan A would be confusing.
  const taken = new Set(model!.plans.map((p) => /^(?:方案|Plan) ([A-H])$/.exec(p.name)?.[1]));
  const letter = [...'ABCDEFGH'].find((c) => !taken.has(c));
  const name = letter ? t().planName(letter) : t().newPlan;
  const { blocks } = source;
  let id = '';
  const done = session!.edit((d) => {
    id = d.add_plan(name, Uint8Array.from(blocks, (b) => b.kind), Uint32Array.from(blocks, (b) => b.width));
  });
  if (!done) return;
  model = readModel(session!.doc!);
  show(id);
  note(t().copied(clip(source.name, 30), name));
}

const PALETTE = ['car', 'sidewalk', 'refuge', 'bike', 'bus-bay', 'bus-lane', 'buffer'] as const;
function drawPalette(): void {
  refill(
    $('palette'),
    ...PALETTE.map((key) => button(kindName(KIND_INDEX[key]), () => add(KIND_INDEX[key]), { data: { kind: key, key } })),
  );
}

function drawEditor(): void {
  const section = current();
  drawPlans();
  drawPicture(section.blocks);
  drawBlocks(section);
  const sum = used(section.blocks);
  $('budget').textContent = t().budget(metres(model!.total), metres(sum), metres(model!.total - sum));

  const { overflow } = section;
  $('overflow').hidden = !overflow.length;
  if (overflow.length) {
    refill(
      $('overflow'),
      t().overflow(overflow.length),
      button(t().deleteOverflow, () => session!.edit((d) => overflow.forEach((b) => d.delete_segment(b.id))), { data: { key: 'overflow' } }),
    );
  }

  const index = chosenIndex();
  const block = section.blocks[index];
  $('chosen').textContent = block ? `${index + 1}. ${kindName(block.kind)}` : t().chooseBlock;
  for (const id of ['narrower', 'wider', 'left', 'right', 'delete', 'width']) input(id).disabled = !block;
  input('left').disabled ||= index === 0;
  input('right').disabled ||= index === section.blocks.length - 1;
  input('previous').disabled = input('next').disabled = !section.blocks.length;
  setValue(input('width'), block ? metres(block.width) : '');
  setValue(input('total'), metres(model!.total));
  setValue(input('title'), model!.title);
  $('plan-tools').hidden = shown === '';
  setValue(input('plan-name'), section.stored);
  const { doc } = session!;
  input('undo').disabled = !doc!.can_undo();
  input('redo').disabled = !doc!.can_redo();
}

function drawMetrics(): void {
  const now = assess(current().blocks);
  const before = shown === '' ? null : assess(model!.base.blocks);
  const compare = (value: (m: Metrics) => string) => (before ? t().before(value(before)) : '');
  const cross = now.crossing;
  const route = !cross
    ? t().noRoad
    : cross.stages > 1
      ? t().stages(cross.stages, metres(cross.longest))
      : t().oneStage(metres(cross.length));
  const items: [string, string, string[]][] = [
    [t().capacity, peopleText(now), [t().bothWays, compare(peopleText)]],
    [t().walkUsual, secondsText(now, WALKING.usual), [route, compare((m) => secondsText(m, WALKING.usual))]],
    [t().walkSchool, secondsText(now, WALKING.school), [t().schoolSpeed, compare((m) => secondsText(m, WALKING.school))]],
  ];
  $('metrics').replaceChildren(
    ...items.map(([name, value, more]) =>
      make('div', {}, make('dt', { text: name }), make('dd', { text: value }, ...more.filter(Boolean).map((text) => make('small', { text })))),
    ),
  );
  const { warnings } = now;
  $('warnings').replaceChildren(
    ...(warnings.length
      ? warnings.map((w) => {
          const [level, rest] = t().warning(w.level, w.text, w.source);
          return make('li', {}, make('strong', { text: level }), rest);
        })
      : [make('li', { text: current().blocks.length ? t().noWarnings : t().addBlocks })]),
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

const spot = (at: number | null): string => (at === null ? t().junction : t().fromLeft(metres(at)));

function drawPins(): void {
  const places: [string, string][] = [];
  if (pinAt !== null) places.push([String(pinAt), t().fromLeft(metres(pinAt))]);
  let left = 0;
  current().blocks.forEach((b, i) => {
    places.push([`block ${b.id} ${Math.round(left + b.width / 2)}`, t().inBlock(i + 1, kindName(b.kind))]);
    left += b.width;
  });
  places.push(['junction', t().junction]);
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
      const where = t().place(clip(sectionOf(model!, pin.plan)!.name, 30), spot(pin.at));
      return make(
        'li',
        {},
        make('span', { class: 'number', text: String(pin.number) }),
        make('span', { class: 'body' }, make('span', { class: 'where', text: where }), pin.text),
        button(t().remove, () => session!.edit((d) => d.delete_pin(pin.id)), {
          data: { key: pin.id },
          attributes: { 'aria-label': t().removePin(pin.number) },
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
    return note(t().pinEmpty);
  }
  const value = select('pin-place').value;
  const at = value === 'junction' ? undefined : Number(value.split(' ').at(-1));
  if (!session!.edit((d) => d.add_pin_in(shown, at, text))) return;
  field.value = '';
  pinAt = null;
}

function savePins(): void {
  const lines = pinNumbers().map((p) => {
    const where = t().place(sectionOf(model!, p.plan)!.name, spot(p.at));
    return `${p.number}. ${t().pinLine(where, p.text)}`;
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
    note(t().noVoterStorage);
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
    ? t().voteHelp + (extra ? t().extraPlans(MAX_PLANS, extra) : '')
    : t().needPlans;
  refill(
    $('ballot'),
    ...(open ? plans : []).map((plan) => {
      const rank = ranking.indexOf(plan.id);
      const el = button('', () => {
        draft = rank < 0 ? [...ranking, plan.id] : ranking.filter((id) => id !== plan.id);
        draw();
      }, { data: { key: plan.id }, attributes: { 'aria-pressed': String(rank >= 0) } });
      el.append(make('b', { text: rank < 0 ? t().unranked : t().rank(rank + 1) }), clip(plan.name, 30));
      return el;
    }),
  );
  const same = ranking.join() === mine.join();
  input('cast').disabled = !open || same;
  input('cast').textContent = mine.length && !ranking.length ? t().withdraw : mine.length ? t().recast : t().cast;
  input('clear-ballot').disabled = !open || !ranking.length;
  const missing = plans.filter((p) => !mine.includes(p.id)).map((p) => t().quote(clip(p.name, 30)));
  setText('my-vote', !open ? '' : mine.length ? t().myVote(mine.map(nameOf), t().join(missing), same) : t().notVoted);

  const result = tally(plans.map((p) => p.id), model!.votes.values());
  $('verdict').textContent = open ? verdict(model!, result) : t().noVoteYet;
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
      tag(name, t().editing(shownName(name)), used(blocks.slice(0, index)) / model.total, `${row * 1.375}rem`, 'editing');
    }
    // Somebody looking at another section points at something that is not here.
    if (x !== null && y !== null && (index >= 0 || sel === `plan/${shown}`)) tag(name, `▲ ${shownName(name)}`, x, `${y * 90}%`, 'pointer');
  }
  $('cursors').replaceChildren(...tags);
}

/** What others changed, read out at most every few seconds: a drag alone is many changes. */
const news = new News();
const NEWS_MS = 5_000;
const tellNews = throttle(() => {
  const text = news.take();
  if (text) $('others').textContent = text;
}, NEWS_MS);

// ---- files and printing ----

async function importSection(file: File): Promise<void> {
  if (file.size > MAX_BYTES) return note(t().fileTooBig(MAX_BYTES / 1024));
  const parsed = parseSection(await file.text());
  if (!parsed.ok) return note(t().notImported(parsed.error));
  const { blocks } = parsed;
  if (used(blocks) > model!.total) {
    return note(t().notImported(t().sectionTooWide(metres(used(blocks)), metres(model!.total))));
  }
  const done = session!.edit((d) =>
    d.replace_section(shown, Uint8Array.from(blocks, (b) => b.kind), Uint32Array.from(blocks, (b) => b.width)),
  );
  if (!done) return;
  choose(null);
  note(t().replaced(clip(current().name, 30)));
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
      ? t().pinsFit(all)
      : t().pinsCut(all, without!, withQr!);
}
function askPrint(): void {
  const list = select('print-plan');
  list.replaceChildren(
    ...model!.plans.map((p) => make('option', { text: clip(p.name, 30), attributes: { value: p.id } })),
    ...(model!.plans.length ? [] : [make('option', { text: t().onlyToday, attributes: { value: '' } })]),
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
  setText('peers', session.online ? t().peers(session.peers) : t().offline);
  $('toggle').textContent = session.online ? t().disconnect : t().reconnect;
  $('main').hidden = !session.doc;
  if (!session.doc || dragging) return;
  model = readModel(session.doc);
  if (!sectionOf(model, shown)) {
    shown = '';
    pinAt = null;
    note(t().planGone);
  }
  if (selected && chosenIndex() < 0) selected = null;
  drawEditor();
  drawMetrics();
  drawPins();
  drawVote();
  drawPeople();
}

/** Packets that did not open. */
let dropped = 0;
function switchLanguage(): void {
  translatePage();
  const other = language() === 'en' ? { text: '中文', lang: 'zh-Hant-TW' } : { text: 'English', lang: 'en' };
  $('language').textContent = other.text;
  $('language').lang = other.lang;
  for (const [id, text] of banners) banner(id, text);
  if (dropped) setText('rejected', t().rejected(dropped));
  $('message').textContent = '';
  $('others').textContent = '';
  drawPalette();
  draw();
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
  input('width').onchange = () => {
    const metresTyped = input('width').valueAsNumber;
    withChosen((b) => (Number.isFinite(metresTyped) ? setWidth(b, metresTyped * 100) : (input('width').value = metres(b.width))));
  };
  input('total').onchange = () => {
    const total = Math.round(input('total').valueAsNumber * 100);
    const least = Math.max(MIN_TOTAL, ...[model!.base, ...model!.plans].map((p) => used(p.blocks)));
    if (total >= least && total <= MAX_TOTAL) return void s.edit((d) => d.set_total(total));
    input('total').value = metres(model!.total);
    note(t().totalRange(metres(least), metres(MAX_TOTAL)));
  };
  input('title').onchange = () => s.edit((d) => d.set_title(input('title').value.trim()));
  input('plan-name').onchange = () => {
    const name = input('plan-name').value.trim();
    if (name) s.edit((d) => d.rename_plan(shown, name));
    else input('plan-name').value = current().stored;
  };
  click('delete-plan', () => {
    const { name, id } = current();
    if (!s.edit((d) => d.delete_plan(id))) return;
    show('');
    // The button that was pressed is gone now.
    $('plans').querySelector('button')?.focus();
    note(t().planDeleted(clip(name, 30)));
  });

  click('add-pin', addPin);
  click('save-pins', savePins);
  click('pin-pick', () => pick(!picking));
  $('blocks').onclick = (e) => {
    if (!picking) return;
    // Enter on a block has no pointer position: take the middle of that block.
    const index = [...$('blocks').querySelectorAll('button')].findIndex((b) => b === e.target);
    const { blocks } = current();
    const middle = e.detail === 0 && index >= 0 ? used(blocks.slice(0, index)) + blocks[index]!.width / 2 : placeOf(e);
    pinAt = Math.round(middle / STEP) * STEP;
    pick(false);
    draw();
    select('pin-place').value = String(pinAt);
    $('pin-text').focus();
  };
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && picking) {
      pick(false);
      $('pin-pick').focus();
    }
  });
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
      () => note(t().linkCopied),
      () => note(t().linkNotCopied),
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
      if (file) action(file).catch(() => note(t().fileUnreadable));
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

useLanguage(savedLanguage());
switchLanguage();
$('language').onclick = () => {
  useLanguage(language() === 'en' ? 'zh-Hant-TW' : 'en');
  saveLanguage();
  switchLanguage();
};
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
    if (value === 'badlink') banner('fatal', () => t().badLink);
  },
  saveError: (text) => banner('save-error', text),
  broken(text, aside) {
    banner('fatal', text);
    $('aside-row').hidden = false;
    $('set-aside').onclick = aside;
  },
  note,
  rejected(count) {
    dropped = count;
    setText('rejected', t().rejected(count));
  },
  draw,
  presence: drawPeople,
  changed(before, after) {
    news.add(readModel({ rows: () => before }), readModel({ rows: () => after }));
    tellNews();
  },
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
  () => banner('fatal', () => t().startFailed),
);
