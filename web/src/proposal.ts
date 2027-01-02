// The proposal: two A4 sheets, filled in just before printing. Only the list of pins can grow
// without limit, so it is measured and what does not fit is counted on the paper.
import { make } from './dom.ts';
import { drawQr, drawSection } from './drawing.ts';
import { longDate, number, t } from './i18n.ts';
import { assess, seconds, WALKING } from './metrics.ts';
import type { Metrics } from './metrics.ts';
import { candidates, clip, kindName, KINDS, metres, used } from './model.ts';
import type { Model, Section } from './model.ts';
import { encodeQr } from './qr.ts';
import { tally } from './tally.ts';
import type { Result } from './tally.ts';

const NAME = 30;
const TITLE = 40;
/** Drawing units across the 182 mm of a sheet between its margins. */
const DRAWING = 760;

/** "人行道 2 段 5 公尺" for each kind: short however many blocks there are. */
export function summary(section: Section): string {
  const { join, paper } = t();
  const parts = KINDS.flatMap((_, kind) => {
    const own = section.blocks.filter((b) => b.kind === kind);
    return own.length ? [paper.kindTotal(kindName(kind), own.length, metres(used(own)))] : [];
  });
  return join(parts) || paper.noBlocks;
}

export function verdict(model: Model, result: Result): string {
  const names = result.winners.map((id) => t().quote(clip(model.plans.find((p) => p.id === id)?.name ?? '', NAME)));
  if (!names.length) return t().noBallots;
  if (names.length === 1) return t().winner(names[0]!, result.ballots);
  return t().tie(t().join(names), result.ballots);
}

/** One row per plan, one column per round. */
export function roundsTable(model: Model, result: Result): HTMLTableElement {
  const head = make('tr', {}, make('th', { text: t().plan, attributes: { scope: 'col' } }));
  result.rounds.forEach((_, i) => head.append(make('th', { text: t().round(i + 1), attributes: { scope: 'col' } })));
  const row = (label: string, cells: string[]) =>
    make('tr', {}, make('th', { text: label, attributes: { scope: 'row' } }), ...cells.map((text) => make('td', { text })));
  const rows = candidates(model).map((plan) =>
    row(
      clip(plan.name, NAME),
      result.rounds.map((round) => {
        const entry = round.counts.find(([id]) => id === plan.id);
        return entry ? t().votes(entry[1], round.out === plan.id) : '—';
      }),
    ),
  );
  if (result.rounds.some((r) => r.exhausted)) {
    rows.push(row(t().exhausted, result.rounds.map((r) => t().votes(r.exhausted, false))));
  }
  return make('table', { class: 'rounds' }, make('thead', {}, head), make('tbody', {}, ...rows));
}

export const peopleText = (m: Metrics) => t().people(number(m.people));
export const secondsText = (m: Metrics, speed: number) => (m.crossing ? t().seconds(seconds(m.crossing.longest, speed)) : '—');

function change(before: number, after: number): string {
  const diff = after - before;
  if (diff === 0) return t().paper.same;
  const share = before > 0 ? t().paper.share(`${diff > 0 ? '+' : ''}${Math.round((diff / before) * 100)}%`) : '';
  return `${diff > 0 ? '+' : ''}${number(diff)}${share}`;
}

function comparison(before: Metrics, after: Metrics | null): HTMLTableElement {
  const { metres: inMetres, paper, today } = t();
  const walk = (m: Metrics, speed: number) => (m.crossing ? seconds(m.crossing.longest, speed) : 0);
  const rows: [string, (m: Metrics) => string, (m: Metrics) => number][] = [
    [paper.capacity, peopleText, (m) => m.people],
    [paper.distance, (m) => (m.crossing ? inMetres(metres(m.crossing.length)) : '—'), (m) => (m.crossing?.length ?? 0) / 100],
    [paper.walkUsual, (m) => secondsText(m, WALKING.usual), (m) => walk(m, WALKING.usual)],
    [paper.walkSchool, (m) => secondsText(m, WALKING.school), (m) => walk(m, WALKING.school)],
    [paper.warnings, (m) => paper.items(m.warnings.length), (m) => m.warnings.length],
  ];
  const columns = [paper.indicator, ...(after ? paper.columns : [today])];
  return make(
    'table',
    {},
    make('thead', {}, make('tr', {}, ...columns.map((text) => make('th', { text, attributes: { scope: 'col' } })))),
    make(
      'tbody',
      {},
      ...rows.map(([label, show, value]) =>
        make(
          'tr',
          {},
          make('th', { text: label, attributes: { scope: 'row' } }),
          make('td', { text: show(before) }),
          ...(after ? [show(after), change(value(before), value(after))] : []).map((text) => make('td', { text })),
        ),
      ),
    ),
  );
}

function sectionFigure(model: Model, section: Section, heading: string): HTMLElement {
  const { paper } = t();
  const pins = model.pins.map((p, i) => ({ ...p, number: i + 1 })).filter((p) => p.plan === section.id);
  const left = section.overflow.length ? paper.hidden(section.overflow.length) : '';
  return make(
    'figure',
    {},
    make('h2', { text: heading }),
    drawSection(model.total, section.blocks, { width: DRAWING, label: paper.colon(heading, summary(section)), pins }),
    make('figcaption', { text: `${summary(section)}${paper.stop}${left}` }),
  );
}

function warnings(heading: string, m: Metrics): HTMLElement {
  const { paper } = t();
  const items = m.warnings.map((w) => make('li', { text: paper.warning(w.level, w.text, w.source) }));
  return make('div', {}, make('h3', { text: heading }), items.length ? make('ul', {}, ...items) : make('p', { text: paper.noWarnings }));
}

/**
 * Fills `root` and gives the number of pins that did not fit. `link` is the room link to print
 * as a QR code: whoever reads the paper can open and change the room.
 */
export function buildProposal(root: HTMLElement, model: Model, planId: string | null, link: string | null): number {
  const say = t();
  const { paper } = say;
  const plan = model.plans.find((p) => p.id === planId) ?? null;
  const planName = plan && clip(plan.name, NAME);
  const title = clip(model.title.trim() || paper.untitled, TITLE);
  const today = longDate(new Date());
  const before = assess(model.base.blocks);
  const after = plan && assess(plan.blocks);
  const result = tally(candidates(model).map((p) => p.id), model.votes.values());

  const head = (page: number) =>
    make('header', {}, make('span', { text: paper.running(title) }), make('span', { text: paper.page(today, page) }));
  const first = make(
    'section',
    { class: 'sheet' },
    head(1),
    make('h1', { text: paper.heading(title) }),
    make('p', { text: paper.width(metres(model.total)) + (planName ? paper.compares(planName) : paper.noPlan) }),
    sectionFigure(model, model.base, paper.before),
    ...(plan ? [sectionFigure(model, plan, paper.after(planName!))] : []),
    comparison(before, after),
    make(
      'div',
      { class: 'columns' },
      warnings(plan ? paper.warningsBefore : paper.warningsOnly, before),
      ...(after ? [warnings(paper.warningsAfter, after)] : []),
    ),
    make('p', {
      class: 'small',
      text: paper.method,
    }),
  );

  const list = make('ol', { class: 'pins' });
  const more = make('p', { class: 'more' });
  const second = make(
    'section',
    { class: 'sheet' },
    head(2),
    make('h2', { text: paper.result }),
    make('p', { class: 'verdict', text: verdict(model, result) }),
    ...(result.rounds.length ? [roundsTable(model, result)] : []),
    make('p', {
      class: 'small',
      text: paper.rules,
    }),
    ...(link
      ? [
          make(
            'div',
            { class: 'invite' },
            drawQr(encodeQr(link), paper.qr),
            make(
              'div',
              {},
              make('h2', { text: paper.back }),
              make('p', {}, make('strong', { text: paper.qrWarning })),
              make('p', { text: paper.qrLimit }),
            ),
          ),
        ]
      : []),
    make('h2', { text: paper.pins(model.pins.length) }),
    list,
    more,
  );
  root.replaceChildren(first, second);

  const items = model.pins.map((pin, i) => {
    const section = model.plans.find((p) => p.id === pin.plan);
    const where = say.place(section ? clip(section.name, NAME) : say.today, pin.at === null ? say.junction : say.fromLeft(metres(pin.at)));
    return make('li', { attributes: { value: String(i + 1) } }, make('b', { text: say.pinLine(where, '') }), pin.text);
  });
  const show = (n: number) => {
    list.replaceChildren(...items.slice(0, n));
    const left = items.length - n;
    more.textContent = left ? paper.pinsLeft(left) : '';
    if (!items.length) more.textContent = paper.noPins;
    return second.scrollHeight <= second.clientHeight;
  };
  root.classList.add('measuring');
  // A street with every warning there is needs the space of smaller drawings.
  for (const size of ['100%', '85%', '70%', '55%']) {
    root.style.setProperty('--drawing', size);
    if (first.scrollHeight <= first.clientHeight) break;
  }
  let fit = items.length;
  if (!show(fit)) {
    let low = 0;
    while (low < fit - 1) {
      const middle = (low + fit) >> 1;
      if (show(middle)) low = middle;
      else fit = middle;
    }
    show((fit = low));
  }
  root.classList.remove('measuring');
  return items.length - fit;
}
