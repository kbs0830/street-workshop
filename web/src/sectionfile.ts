// Cross-section files, `docs/section.schema.json`. This project's own format, not a standard.
// A file is checked completely before anything in the room changes.
import { KIND_INDEX, KINDS, MAX_BLOCK, MAX_BLOCKS, MAX_TOTAL, metres, MIN_TOTAL, used } from './model.ts';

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
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return fail('不是 JSON 檔');
  }
  if (!record(file) || file['format'] !== FORMAT) return fail('不是本工具的斷面檔');
  if (file['version'] !== 1) return fail('斷面檔的版本不支援');
  const { totalCm, segments, name = '' } = file;
  if (typeof name !== 'string' || name.length > 100) return fail('名稱不是 100 字以內的文字');
  if (!whole(totalCm, MIN_TOTAL, MAX_TOTAL)) {
    return fail(`路寬 totalCm 要是 ${MIN_TOTAL}～${MAX_TOTAL} 的整數公分`);
  }
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > MAX_BLOCKS) {
    return fail(`segments 要有 1～${MAX_BLOCKS} 塊`);
  }
  const blocks: Blocks = [];
  for (const [i, segment] of segments.entries()) {
    const key: unknown = record(segment) ? segment['kind'] : undefined;
    if (typeof key !== 'string' || !Object.hasOwn(KIND_INDEX, key)) return fail(`第 ${i + 1} 塊的種類不認得`);
    const kind = KIND_INDEX[key as keyof typeof KIND_INDEX];
    const { label, min } = KINDS[kind]!;
    const width: unknown = segment.widthCm;
    if (!whole(width, min, MAX_BLOCK)) {
      return fail(`第 ${i + 1} 塊（${label}）的寬度要是 ${min}～${MAX_BLOCK} 的整數公分`);
    }
    blocks.push({ kind, width });
  }
  if (used(blocks) > totalCm) return fail(`各塊加起來 ${metres(used(blocks))} 公尺，超過路寬 ${metres(totalCm)} 公尺`);
  return { ok: true, name: name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim(), total: totalCm, blocks };
}
