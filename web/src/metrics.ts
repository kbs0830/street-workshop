// Rough indicators of a cross-section. Every number here has its source in docs/WORKSHOP.md.
import { t } from './i18n.ts';
import { KIND_INDEX, metres, used } from './model.ts';

/** People per hour for a 3 m wide lane or equivalent width: Global Street Design Guide. */
export const PEOPLE_PER_HOUR = { sidewalk: 8_000, bike: 7_000, 'bus-lane': 6_000, car: 1_100 } as const;
const LANE_CM = 300;
/** Metres per second: 道路交通標誌標線號誌設置規則 article 231. */
export const WALKING = { usual: 1.0, school: 0.8 } as const;
/** 市區道路及附屬工程設計規範 (2026-04-23), sections in the comments. */
export const GUIDE = {
  refugeAdvised: 1_500, // 15.2.5
  refugeRequired: 2_500, // 15.2.5
  refugeWidth: 150, // 15.2.5
  sidewalkAdvised: 250, // 6.1
  mainRoadLane: 300, // 2.2.1
  busLaneAdvised: 350, // 2.2.4
} as const;

type Blocks = readonly { kind: number; width: number }[];
/** `level` keeps the force of the design code: 應 (required), 宜 (advised), or a note of our own. */
export type Warning = { level: string; text: string; source: string };
export type Crossing = {
  /** Kerb to kerb, in cm. */
  length: number;
  /** The longest walk without a place to wait, in cm. */
  longest: number;
  stages: number;
};
export type Metrics = { people: number; crossing: Crossing | null; warnings: Warning[] };

const { sidewalk: WALK, car: CAR, bike: BIKE, 'bus-lane': BUS, refuge: REFUGE, buffer: BUFFER, 'bus-bay': BAY } = KIND_INDEX;
const beside = (kind: number) => kind === WALK || kind === BUFFER;

export function peoplePerHour(blocks: Blocks): number {
  let sum = 0;
  for (const { kind, width } of blocks) {
    // A wider lane still takes one row of vehicles; walking and cycling space scales.
    if (kind === CAR) sum += PEOPLE_PER_HOUR.car;
    else if (kind === BUS) sum += PEOPLE_PER_HOUR['bus-lane'];
    else if (kind === WALK) sum += (PEOPLE_PER_HOUR.sidewalk * width) / LANE_CM;
    else if (kind === BIKE) sum += (PEOPLE_PER_HOUR.bike * width) / LANE_CM;
  }
  return Math.round(sum / 100) * 100;
}

/** The roadway is what is left after the sidewalks and buffers at both edges. */
function roadway(blocks: Blocks): Blocks {
  const first = blocks.findIndex((b) => !beside(b.kind));
  return first < 0 ? [] : blocks.slice(first, blocks.findLastIndex((b) => !beside(b.kind)) + 1);
}

export function crossing(blocks: Blocks): Crossing | null {
  const road = roadway(blocks);
  if (!road.length) return null;
  const stages = [0];
  for (const { kind, width } of road) {
    if (kind === REFUGE && width >= GUIDE.refugeWidth) stages.push(0);
    else stages[stages.length - 1]! += width;
  }
  const walked = stages.filter((w) => w > 0);
  return { length: used(road), longest: Math.max(0, ...walked), stages: Math.max(1, walked.length) };
}

export const seconds = (cm: number, speed: number): number => Math.ceil(cm / 100 / speed);

function warningsFor(blocks: Blocks, cross: Crossing | null): Warning[] {
  const list: Warning[] = [];
  const say = t();
  const { must, should, notice } = say;
  const add = (level: string, text: string, section?: string) =>
    list.push({ level, text, source: section ? say.code(section) : say.codeSidewalks });
  const narrow = (kind: number, below: number) => blocks.filter((b) => b.kind === kind && b.width < below).length;

  const edge = blocks.filter((b) => b.kind !== BUFFER);
  const [left, right] = [edge[0]?.kind !== WALK, edge.at(-1)?.kind !== WALK];
  if (left || right) add(must, say.noSidewalk(left, right));
  if (cross) {
    const length = metres(cross.length);
    const wide = blocks.some((b) => b.kind === REFUGE && b.width >= GUIDE.refugeWidth);
    if (!wide && cross.length >= GUIDE.refugeRequired) {
      add(must, say.refugeRequired(length), '15.2.5');
    } else if (!wide && cross.length >= GUIDE.refugeAdvised) {
      add(should, say.refugeAdvised(length), '15.2.5');
    }
  }
  const refuges = narrow(REFUGE, GUIDE.refugeWidth);
  if (refuges) add(should, say.narrowRefuges(refuges), '15.2.5');
  const walks = narrow(WALK, GUIDE.sidewalkAdvised);
  if (walks) add(should, say.narrowWalks(walks), '6.1');
  const lanes = narrow(CAR, GUIDE.mainRoadLane);
  if (lanes) add(notice, say.narrowLanes(lanes), '2.2.1');
  const buses = narrow(BUS, GUIDE.busLaneAdvised);
  if (buses) add(should, say.narrowBuses(buses), '2.2.4');
  const inner = (i: number, side: Blocks) =>
    blocks[i]!.kind === BAY && side.some((b) => b.kind === CAR || b.kind === BUS);
  if (blocks.some((_, i) => inner(i, blocks.slice(0, i)) && inner(i, blocks.slice(i + 1)))) {
    add(notice, say.innerBay, '10.1.1');
  }
  return list;
}

export function assess(blocks: Blocks): Metrics {
  const cross = crossing(blocks);
  return { people: peoplePerHour(blocks), crossing: cross, warnings: blocks.length ? warningsFor(blocks, cross) : [] };
}
