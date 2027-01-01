// The proposal: two A4 sheets, filled in just before printing. Only the list of pins can grow
// without limit, so it is measured and what does not fit is counted on the paper.
import { make } from './dom.ts';
import { drawQr, drawSection } from './drawing.ts';
import { assess, seconds, WALKING } from './metrics.ts';
import type { Metrics } from './metrics.ts';
import { candidates, clip, KINDS, metres, used } from './model.ts';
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
  return KINDS.flatMap(({ label }, kind) => {
    const own = section.blocks.filter((b) => b.kind === kind);
    return own.length ? [`${label} ${own.length} 塊共 ${metres(used(own))} 公尺`] : [];
  }).join('、') || '還沒有積木';
}

export function verdict(model: Model, result: Result): string {
  const names = result.winners.map((id) => `「${clip(model.plans.find((p) => p.id === id)?.name ?? '', NAME)}」`);
  if (!names.length) return '還沒有人投票。';
  if (names.length === 1) return `${names[0]}勝出，共 ${result.ballots} 票。`;
  return `平手：${names.join('、')}，共 ${result.ballots} 票。計票分不出高下，請現場討論決定。`;
}

/** One row per plan, one column per round. */
export function roundsTable(model: Model, result: Result): HTMLTableElement {
  const head = make('tr', {}, make('th', { text: '方案', attributes: { scope: 'col' } }));
  result.rounds.forEach((_, i) => head.append(make('th', { text: `第 ${i + 1} 輪`, attributes: { scope: 'col' } })));
  const row = (label: string, cells: string[]) =>
    make('tr', {}, make('th', { text: label, attributes: { scope: 'row' } }), ...cells.map((text) => make('td', { text })));
  const rows = candidates(model).map((plan) =>
    row(
      clip(plan.name, NAME),
      result.rounds.map((round) => {
        const entry = round.counts.find(([id]) => id === plan.id);
        return entry ? `${entry[1]} 票${round.out === plan.id ? '，淘汰' : ''}` : '—';
      }),
    ),
  );
  if (result.rounds.some((r) => r.exhausted)) {
    rows.push(row('沒有下一個志願', result.rounds.map((r) => `${r.exhausted} 票`)));
  }
  return make('table', { class: 'rounds' }, make('thead', {}, head), make('tbody', {}, ...rows));
}

export const peopleText = (m: Metrics) => `約 ${m.people.toLocaleString('zh-TW')} 人`;
export const secondsText = (m: Metrics, speed: number) => (m.crossing ? `${seconds(m.crossing.longest, speed)} 秒` : '—');

function change(before: number, after: number): string {
  const diff = after - before;
  if (diff === 0) return '不變';
  const share = before > 0 ? `（${diff > 0 ? '+' : ''}${Math.round((diff / before) * 100)}%）` : '';
  return `${diff > 0 ? '+' : ''}${diff.toLocaleString('zh-TW')}${share}`;
}

function comparison(before: Metrics, after: Metrics | null): HTMLTableElement {
  const walk = (m: Metrics, speed: number) => (m.crossing ? seconds(m.crossing.longest, speed) : 0);
  const rows: [string, (m: Metrics) => string, (m: Metrics) => number][] = [
    ['每小時運人量上限（各車道雙向合計）', peopleText, (m) => m.people],
    ['過街距離（路緣到路緣）', (m) => (m.crossing ? `${metres(m.crossing.length)} 公尺` : '—'), (m) => (m.crossing?.length ?? 0) / 100],
    ['過街秒數，一般行人（最長一段）', (m) => secondsText(m, WALKING.usual), (m) => walk(m, WALKING.usual)],
    ['過街秒數，學童多的地點（最長一段）', (m) => secondsText(m, WALKING.school), (m) => walk(m, WALKING.school)],
    ['安全提醒', (m) => `${m.warnings.length} 項`, (m) => m.warnings.length],
  ];
  const columns = after ? ['指標（估算）', '改造前', '改造後', '變化'] : ['指標（估算）', '現況'];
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
  const pins = model.pins.map((p, i) => ({ ...p, number: i + 1 })).filter((p) => p.plan === section.id);
  const left = section.overflow.length ? `另有 ${section.overflow.length} 塊放不進路寬，沒有畫出來。` : '';
  return make(
    'figure',
    {},
    make('h2', { text: heading }),
    drawSection(model.total, section.blocks, { width: DRAWING, label: `${heading}：${summary(section)}`, pins }),
    make('figcaption', { text: `${summary(section)}。${left}` }),
  );
}

function warnings(heading: string, m: Metrics): HTMLElement {
  const items = m.warnings.map((w) => make('li', { text: `［${w.level}］${w.text}（${w.source}）` }));
  return make('div', {}, make('h3', { text: heading }), items.length ? make('ul', {}, ...items) : make('p', { text: '沒有觸發提醒。' }));
}

/**
 * Fills `root` and gives the number of pins that did not fit. `link` is the room link to print
 * as a QR code: whoever reads the paper can open and change the room.
 */
export function buildProposal(root: HTMLElement, model: Model, planId: string | null, link: string | null): number {
  const plan = model.plans.find((p) => p.id === planId) ?? null;
  const planName = plan && clip(plan.name, NAME);
  const title = clip(model.title.trim() || '街道改造', TITLE);
  const today = new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' });
  const before = assess(model.base.blocks);
  const after = plan && assess(plan.blocks);
  const result = tally(candidates(model).map((p) => p.id), model.votes.values());

  const head = (page: number) =>
    make('header', {}, make('span', { text: `${title}　街道改造提案書` }), make('span', { text: `${today}　第 ${page} 頁，共 2 頁` }));
  const first = make(
    'section',
    { class: 'sheet' },
    head(1),
    make('h1', { text: `${title}　改造提案` }),
    make('p', { text: `路寬 ${metres(model.total)} 公尺。${planName ? `比較現況與「${planName}」。` : '還沒有改造方案，只列出現況。'}` }),
    sectionFigure(model, model.base, '改造前（現況）'),
    ...(plan ? [sectionFigure(model, plan, `改造後：${planName}`)] : []),
    comparison(before, after),
    make(
      'div',
      { class: 'columns' },
      warnings(plan ? '改造前的提醒' : '提醒', before),
      ...(after ? [warnings('改造後的提醒', after)] : []),
    ),
    make('p', {
      class: 'small',
      text:
        '指標是用斷面寬度推估，不是交通量調查，也不能代替設計審查。運人量係數：Global Street Design Guide。' +
        '步行速率：道路交通標誌標線號誌設置規則第 231 條。提醒門檻：市區道路及附屬工程設計規範（115 年 4 月 23 日修正）。',
    }),
  );

  const list = make('ol', { class: 'pins' });
  const more = make('p', { class: 'more' });
  const second = make(
    'section',
    { class: 'sheet' },
    head(2),
    make('h2', { text: '排序投票結果' }),
    make('p', { class: 'verdict', text: verdict(model, result) }),
    ...(result.rounds.length ? [roundsTable(model, result)] : []),
    make('p', {
      class: 'small',
      text: '每輪淘汰票數最少的方案，選票轉給下一個志願，過半者勝。一個瀏覽器一票；換瀏覽器或清除資料就能再投，這份結果適合現場凝聚共識，不能當成正式表決。',
    }),
    ...(link
      ? [
          make(
            'div',
            { class: 'invite' },
            drawQr(encodeQr(link), '房間連結的 QR Code'),
            make(
              'div',
              {},
              make('h2', { text: '回到這個房間' }),
              make('p', {}, make('strong', { text: '這個 QR Code 就是房間的鑰匙：拿到這張紙的人都能讀、改、刪房間的全部內容。' })),
              make('p', { text: '目前只有同一個瀏覽器的分頁會自動同步。用別的裝置掃描後，要再匯入房間檔才看得到內容。' }),
            ),
          ),
        ]
      : []),
    make('h2', { text: `插針留言（${model.pins.length} 則）` }),
    list,
    more,
  );
  root.replaceChildren(first, second);

  const items = model.pins.map((pin, i) => {
    const section = model.plans.find((p) => p.id === pin.plan);
    const where = `${section ? clip(section.name, NAME) : '現況'}，${pin.at === null ? '路口' : `左起 ${metres(pin.at)} 公尺`}`;
    return make('li', { attributes: { value: String(i + 1) } }, make('b', { text: `${where}：` }), pin.text);
  });
  const show = (n: number) => {
    list.replaceChildren(...items.slice(0, n));
    const left = items.length - n;
    more.textContent = left ? `版面放不下，另有 ${left} 則沒有印出來。完整清單請在頁面按「下載全部留言」。` : '';
    if (!items.length) more.textContent = '沒有留言。';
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
