// The cross-section as SVG, for the screen and for paper. Colours are fixed: the picture sits
// on its own light ground in both themes, and prints as it looks.
import { language, t } from './i18n.ts';
import { KIND_INDEX, kindName, KINDS, metres } from './model.ts';
import type { Pin } from './model.ts';

const INK = '#1a1a1a';
const SHAPE = '#4c5661';
const GREEN = '#4f7a4a';
const SVG = 'http://www.w3.org/2000/svg';
const LABEL = 14;
/** Latin letters turned on their side: size, and how much of it a letter is wide on average. */
const TURNED = 11;
const LETTER = 0.56;
/** Room for labels and widths under the road surface. */
const FOOT = 84;

type Attributes = Record<string, string | number>;
function el(tag: string, attributes: Attributes, ...children: (Node | string)[]): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}
export const svg = (width: number, height: number, attributes: Attributes, ...children: Node[]) =>
  el('svg', { viewBox: `0 0 ${width} ${height}`, ...attributes }, ...children) as SVGSVGElement;

/** Something recognisable standing on a block, `scale` pixels per cm. */
function figure(kind: number, centre: number, ground: number, scale: number, width: number): SVGElement[] {
  const box = (w: number, h: number, up: number, fill: string, round = 0) =>
    el('rect', {
      x: centre - (w * scale) / 2,
      y: ground - (up + h) * scale,
      width: w * scale,
      height: h * scale,
      rx: round * scale,
      fill,
    });
  const disc = (r: number, up: number, fill: string) =>
    el('circle', { cx: centre, cy: ground - up * scale, r: r * scale, fill });
  const person = (up: number) => [box(44, 130, up, SHAPE, 18), disc(17, up + 152, SHAPE)];
  switch (kind) {
    case KIND_INDEX.sidewalk:
      return person(0);
    case KIND_INDEX.car:
      return [box(150, 50, 90, SHAPE, 20), box(120, 32, 96, '#eef1f4', 8), box(180, 62, 28, SHAPE, 14), box(160, 28, 0, INK)];
    case KIND_INDEX.bike:
      return [box(8, 70, 0, INK), ...person(50)];
    case KIND_INDEX['bus-lane']:
    case KIND_INDEX['bus-bay']:
      return [box(250, 270, 30, '#9a4a3c', 16), box(220, 120, 130, '#eef1f4', 8), box(210, 30, 0, INK)];
    case KIND_INDEX.refuge:
      return [box(width, 18, 0, '#8b8f86'), ...person(18)];
    default:
      return [box(10, 120, 0, '#7a5b3c'), disc(Math.min(70, width / 2 + 20), 160, GREEN)];
  }
}

/**
 * `width` is in pixels on screen or the same units on paper. `pins` are numbered as given;
 * the ones about the junction have no place here.
 */
export function drawSection(
  total: number,
  blocks: readonly { kind: number; width: number }[],
  options: { width: number; label: string; pins?: readonly (Pick<Pin, 'at'> & { number: number })[] },
): SVGSVGElement {
  const { width } = options;
  const scale = width / total;
  // On a narrow street true scale would make the figures taller than the page.
  const upright = Math.min(scale, 0.42);
  const ground = Math.max(60, 330 * upright) + 22;
  const height = ground + FOOT + 1;
  const parts: SVGElement[] = [];
  let left = 0;
  for (const block of blocks) {
    const { fill } = KINDS[block.kind]!;
    const label = kindName(block.kind);
    const w = block.width * scale;
    const centre = left + w / 2;
    parts.push(...figure(block.kind, centre, ground, upright, w / upright));
    parts.push(el('rect', { x: left, y: ground, width: w, height: FOOT, fill, stroke: INK, 'stroke-width': 0.75 }));
    const text = (y: number, content: string, size = LABEL) =>
      el('text', { x: centre, y, 'font-size': size, 'text-anchor': 'middle', fill: INK }, content);
    const chars = [...label];
    const latin = language() === 'en';
    if (w >= chars.length * LABEL * (latin ? LETTER : 1) + 4) parts.push(text(ground + 34, label));
    else if (latin) {
      // Too narrow for a line: turned, between the road surface and the width.
      const y = ground + (FOOT - 20) / 2;
      if (w >= TURNED + 3) {
        const turned = { x: centre, y: y + 4, 'font-size': TURNED, 'text-anchor': 'middle', fill: INK, transform: `rotate(-90 ${centre} ${y})` };
        parts.push(el('text', turned, label));
      }
    }
    // The same in Chinese: one character below the other.
    else if (w >= LABEL + 2) chars.forEach((c, i) => parts.push(text(ground + 15 + i * 13.5, c, 12.5)));
    if (w >= 24) parts.push(text(ground + FOOT - 8, metres(block.width), 12.5));
    left += w;
  }
  if (width - left > 1) {
    const w = width - left;
    parts.push(
      el('rect', { x: left, y: ground, width: w, height: FOOT, fill: 'none', stroke: '#5f6368', 'stroke-width': 0.75, 'stroke-dasharray': '4 3' }),
    );
    if (w >= 34) {
      parts.push(el('text', { x: left + w / 2, y: ground + 34, 'font-size': 12.5, 'text-anchor': 'middle', fill: '#4a4f55' }, t().unused));
    }
  }
  for (const { at, number } of options.pins ?? []) {
    if (at === null) continue;
    const x = Math.min(width - 10, Math.max(10, at * scale));
    parts.push(
      el('line', { x1: x, x2: x, y1: 20, y2: ground, stroke: '#a3261b', 'stroke-width': 1.25 }),
      el('circle', { cx: x, cy: 11, r: 10, fill: '#a3261b' }),
      el('text', { x, y: 15, 'font-size': 11, 'font-weight': 700, 'text-anchor': 'middle', fill: '#fff' }, String(number)),
    );
  }
  return svg(width, height, { role: 'img', 'aria-label': options.label, class: 'section' }, ...parts);
}

/** A QR code with its quiet zone, as one path. */
export function drawQr(grid: boolean[][], label: string): SVGSVGElement {
  const size = grid.length + 8;
  const path = grid.flatMap((row, r) => row.flatMap((dark, c) => (dark ? [`M${c + 4} ${r + 4}h1v1h-1z`] : []))).join('');
  return svg(
    size,
    size,
    { role: 'img', 'aria-label': label, class: 'qr', 'shape-rendering': 'crispEdges' },
    el('rect', { width: size, height: size, fill: '#fff' }),
    el('path', { d: path, fill: '#000' }),
  );
}
