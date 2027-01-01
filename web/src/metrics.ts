// Rough indicators of a cross-section. Every number here has its source in docs/WORKSHOP.md.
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
export type Warning = { level: '應' | '宜' | '提醒'; text: string; source: string };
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
  const add = (level: Warning['level'], text: string, source: string) => list.push({ level, text, source });
  const narrow = (kind: number, below: number) => blocks.filter((b) => b.kind === kind && b.width < below).length;

  const edge = blocks.filter((b) => b.kind !== BUFFER);
  const missing = [edge[0]?.kind !== WALK && '左側', edge.at(-1)?.kind !== WALK && '右側'].filter(Boolean);
  if (missing.length) add('應', `${missing.join('、')}沒有人行道。`, '設計規範第六章');
  if (cross) {
    const length = metres(cross.length);
    const wide = blocks.some((b) => b.kind === REFUGE && b.width >= GUIDE.refugeWidth);
    if (!wide && cross.length >= GUIDE.refugeRequired) {
      add('應', `過街距離 ${length} 公尺，達 25 公尺，應設庇護島。`, '設計規範 15.2.5');
    } else if (!wide && cross.length >= GUIDE.refugeAdvised) {
      add('宜', `過街距離 ${length} 公尺，達 15 公尺，宜設庇護島。`, '設計規範 15.2.5');
    }
  }
  const refuges = narrow(REFUGE, GUIDE.refugeWidth);
  if (refuges) add('宜', `${refuges} 座庇護島不到 1.5 公尺，行人不容易站穩，過街時間不把它當成中途停留點。`, '設計規範 15.2.5');
  const walks = narrow(WALK, GUIDE.sidewalkAdvised);
  if (walks) add('宜', `${walks} 段人行道不到 2.5 公尺（淨寬還要再扣掉路燈、電箱等設施）。`, '設計規範 6.1');
  const lanes = narrow(CAR, GUIDE.mainRoadLane);
  if (lanes) add('提醒', `${lanes} 條車道不到 3 公尺，只有服務道路可以這麼窄。`, '設計規範 2.2.1');
  const buses = narrow(BUS, GUIDE.busLaneAdvised);
  if (buses) add('宜', `${buses} 條公車道不到 3.5 公尺。`, '設計規範 2.2.4');
  const inner = (i: number, side: Blocks) =>
    blocks[i]!.kind === BAY && side.some((b) => b.kind === CAR || b.kind === BUS);
  if (blocks.some((_, i) => inner(i, blocks.slice(0, i)) && inner(i, blocks.slice(i + 1)))) {
    add('提醒', '公車彎夾在車道中間，乘客要穿越車道才能上車。', '設計規範 10.1.1');
  }
  return list;
}

export function assess(blocks: Blocks): Metrics {
  const cross = crossing(blocks);
  return { people: peoplePerHour(blocks), crossing: cross, warnings: blocks.length ? warningsFor(blocks, cross) : [] };
}
