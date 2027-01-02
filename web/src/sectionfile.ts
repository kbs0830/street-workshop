// Cross-section files, `docs/section.schema.json`. This project's own format, not a standard.
// A file is checked completely before anything in the room changes.
import { t } from './i18n.ts';
import { KIND_INDEX, kindName, KINDS, MAX_BLOCK, MAX_BLOCKS, MAX_TOTAL, metres, MIN_TOTAL, used } from './model.ts';

export const FORMAT = 'street-workshop-section';
/** Checked before a file is read. 200 blocks take about 10 KB. */
export const MAX_BYTES = 64 * 1024;
type Blocks = { kind: number; width: number }[];
export type Parsed = { ok: true; name: string; total: number; blocks: Blocks } | { ok: false; error: string };

export function writeSection(name: string, totalCm: number, blocks: readonly { kind: number; width: number }[]): string {
  const segments = blocks.map((b) => ({ kind: KINDS[b.kind]!.key, widthCm: b.width }));
  return `${JSON.stringify({ format: FORMAT, version: 1, name, totalCm, segments }, null, 2)}\n`;
}

const whole = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseSection(text: string): Parsed {
  const fail = (error: string): Parsed => ({ ok: false, error });
  const say = t().section;
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return fail(say.notJson);
  }
  if (!record(file) || file['format'] !== FORMAT) return fail(say.notOurs);
  if (file['version'] !== 1) return fail(say.version);
  const { totalCm, segments, name = '' } = file;
  if (typeof name !== 'string' || name.length > 100) return fail(say.name);
  if (!whole(totalCm, MIN_TOTAL, MAX_TOTAL)) return fail(say.total(MIN_TOTAL, MAX_TOTAL));
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > MAX_BLOCKS) {
    return fail(say.count(MAX_BLOCKS));
  }
  const blocks: Blocks = [];
  for (const [i, segment] of segments.entries()) {
    const key: unknown = record(segment) ? segment['kind'] : undefined;
    if (typeof key !== 'string' || !Object.hasOwn(KIND_INDEX, key)) return fail(say.kind(i + 1));
    const kind = KIND_INDEX[key as keyof typeof KIND_INDEX];
    const { min } = KINDS[kind]!;
    const width: unknown = segment.widthCm;
    if (!whole(width, min, MAX_BLOCK)) return fail(say.width(i + 1, kindName(kind), min, MAX_BLOCK));
    blocks.push({ kind, width });
  }
  if (used(blocks) > totalCm) return fail(say.sum(metres(used(blocks)), metres(totalCm)));
  return { ok: true, name: name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim(), total: totalCm, blocks };
}
