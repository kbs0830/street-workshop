// The document as the page uses it. Names and texts in it are typed by participants: they
// are untrusted and only ever shown with textContent.
import { t } from './i18n.ts';
import type { Room } from './types.ts';

/** Same order as the core's segment kinds (`MIN_CM` in crates/street-core/src/view.rs). Names: `kindName`. */
export const KINDS = [
  { key: 'sidewalk', min: 150, usual: 250, fill: '#ddd5c6' },
  { key: 'car', min: 280, usual: 300, fill: '#c9ccd2' },
  { key: 'bike', min: 150, usual: 200, fill: '#b9dcc4' },
  { key: 'bus-lane', min: 300, usual: 350, fill: '#e9c5b8' },
  { key: 'refuge', min: 100, usual: 150, fill: '#d3e0a2' },
  { key: 'buffer', min: 30, usual: 100, fill: '#a9cfc9' },
  { key: 'bus-bay', min: 300, usual: 300, fill: '#f0d99a' },
] as const;
export type KindKey = (typeof KINDS)[number]['key'];
export const KIND_INDEX = Object.fromEntries(KINDS.map((k, i) => [k.key, i])) as Record<KindKey, number>;
export const kindName = (kind: number): string => t().kinds[KINDS[kind]!.key];

export const MIN_TOTAL = 300;
export const MAX_TOTAL = 10_000;
export const MAX_BLOCK = 2_000;
export const MAX_BLOCKS = 200;
export const MAX_PLANS = 4;

export type Block = { id: string; kind: number; width: number };
/** `id` is empty for the street as it is today. `name` is for reading, `stored` is what people typed. */
export type Section = { id: string; name: string; stored: string; blocks: Block[]; overflow: Block[] };
export type Pin = { id: string; plan: string; at: number | null; text: string };
export type Model = {
  title: string;
  total: number;
  base: Section;
  /** Every plan. Only the first `MAX_PLANS` take part in the vote. */
  plans: Section[];
  votes: Map<string, string[]>;
  pins: Pin[];
};

const WIDTH = 6;

export function readModel(room: Pick<Room, 'rows'>): Model {
  const cells = room.rows();
  const base: Section = { id: '', name: t().today, stored: '', blocks: [], overflow: [] };
  const sections = new Map([['', base]]);
  const model: Model = { title: '', total: MIN_TOTAL, base, plans: [], votes: new Map(), pins: [] };
  for (let i = 0; i < cells.length; i += WIDTH) {
    const [type, a, b, c, d, e] = cells.slice(i, i + WIDTH) as [string, string, string, string, string, string];
    if (type === 'street') {
      model.total = Number(a);
      model.title = b;
    } else if (type === 'plan') {
      const plan: Section = { id: a, name: b.trim() || t().unnamed, stored: b, blocks: [], overflow: [] };
      model.plans.push(plan);
      sections.set(a, plan);
    } else if (type === 'seg') {
      const section = sections.get(a);
      section?.[e ? 'overflow' : 'blocks'].push({ id: b, kind: Number(c), width: Number(d) });
    } else if (type === 'vote') {
      model.votes.set(a, b ? b.split(',') : []);
    } else if (type === 'pin') {
      model.pins.push({ id: a, plan: b, at: c === '' ? null : Number(c), text: d });
    }
  }
  // Two people can pick the same name at once. Tell those plans apart.
  const seen = new Map<string, number>();
  for (const plan of model.plans) {
    const n = (seen.get(plan.name) ?? 0) + 1;
    seen.set(plan.name, n);
    if (n > 1) plan.name = t().sameName(plan.name, n);
  }
  const rank = new Map([...sections.keys()].map((id, i) => [id, i]));
  model.pins.sort(
    (p, q) => rank.get(p.plan)! - rank.get(q.plan)! || (p.at ?? Infinity) - (q.at ?? Infinity) || (p.id < q.id ? -1 : 1),
  );
  return model;
}

export const candidates = (model: Model): Section[] => model.plans.slice(0, MAX_PLANS);
export const sectionOf = (model: Model, id: string): Section | undefined =>
  id === '' ? model.base : model.plans.find((p) => p.id === id);
export const used = (blocks: readonly { width: number }[]): number => blocks.reduce((sum, b) => sum + b.width, 0);
/** Centimetres as metres, without trailing zeros: 350 is "3.5". */
export const metres = (cm: number): string => String(Math.round(cm) / 100);
export const clip = (text: string, max: number): string => {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
};
