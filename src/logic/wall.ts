import { PHYS, WALL } from '../config.ts';
import { fitStep } from './grades.ts';
import { createSeededRandom } from '../utils/random.ts';

/** jug 큰 홀드 · crimp 작은 홀드 · foot 발 전용 작은 홀드 · top 꼭대기 */
export type HoldKind = 'jug' | 'crimp' | 'top' | 'foot';

export interface Hold {
  id: number;
  x: number;
  y: number;
  kind: HoldKind;
  /** 등뼈 길(반드시 오를 수 있는 줄)에 있는 홀드인지. 시험에서만 쓴다. */
  spine?: boolean;
  /** 루트 색(도전 모드). 없으면 종류별 기본 색. */
  color?: string;
  /** 다른 루트 홀드: 보이기만 하고 잡거나 디딜 수 없다. */
  off?: boolean;
  /** 쉬는 자리: 두 손 모아 쉴 큰 홀드(아래에 발 홀드가 있음). 화면에 '쉼'으로 표시 */
  rest?: boolean;
}

/** 손으로 잡을 수 있는 홀드인지. */
export function canHand(h: Hold): boolean {
  return !h.off && h.kind !== 'foot';
}

/** 발로 디딜 수 있는 홀드인지. */
export function canFoot(h: Hold): boolean {
  return !h.off;
}

/** 높이에 따른 난이도 0(쉬움)~1(가장 어려움). */
export function difficultyAt(y: number): number {
  return Math.min(1, Math.max(0, y / WALL.hardHeight));
}

function hash(seed: number, chunk: number): number {
  let h = (seed ^ Math.imul(chunk + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

/**
 * 끝없는 벽을 덩어리 단위로 만든다. 같은 시드와 덩어리 번호는 늘 같은 홀드를 준다.
 * 덩어리는 아래 덩어리의 마지막 등뼈 홀드에서 이어 붙여야 하므로 차례대로 만든다.
 */
export class EndlessWall {
  readonly holds: Hold[] = [];
  private nextId = 0;
  private builtChunks = 0;
  private lastSpine: { x: number; y: number };

  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
    const start: Hold = { id: this.nextId++, x: 0, y: WALL.startHoldY, kind: 'jug', spine: true };
    const start2: Hold = { id: this.nextId++, x: 0.55, y: WALL.startHoldY + 0.15, kind: 'jug', spine: true };
    // 시작 발 홀드
    const foot1: Hold = { id: this.nextId++, x: -0.15, y: 0.75, kind: 'foot' };
    const foot2: Hold = { id: this.nextId++, x: 0.6, y: 0.9, kind: 'foot' };
    this.holds.push(start, start2, foot1, foot2);
    this.lastSpine = { x: start2.x, y: start2.y };
  }

  /** 높이 y까지 벽이 있도록 덩어리를 만든다. 새로 만든 홀드를 돌려준다. */
  ensureUpTo(y: number): Hold[] {
    const added: Hold[] = [];
    while (this.builtChunks * WALL.chunkHeight < y) {
      added.push(...this.buildChunk(this.builtChunks));
      this.builtChunks += 1;
    }
    return added;
  }

  /** 높이 y 아래 홀드를 지운다(오래 오르면 메모리가 늘지 않게). 지운 홀드를 돌려준다. */
  dropBelow(y: number): Hold[] {
    const dropped: Hold[] = [];
    for (let i = this.holds.length - 1; i >= 0; i -= 1) {
      if (this.holds[i].y < y) dropped.push(...this.holds.splice(i, 1));
    }
    return dropped;
  }

  private buildChunk(chunk: number): Hold[] {
    const rng = createSeededRandom(hash(this.seed, chunk));
    const top = (chunk + 1) * WALL.chunkHeight;
    const bottom = chunk * WALL.chunkHeight;
    const added: Hold[] = [];
    const limit = WALL.halfWidth - 0.4;

    // 1) 등뼈 길: 바로 앞 홀드에서 손이 닿는 거리 안에 다음 홀드를 둔다.
    while (this.lastSpine.y < top) {
      const d = difficultyAt(this.lastSpine.y);
      const gap = WALL.spineGapMin + WALL.spineGapGrowth * d +
        rng() * (WALL.spineGapMax - WALL.spineGapMin);
      const step = fitStep((rng() * 2 - 1) * WALL.spineShiftMax, gap, PHYS.staticReach - 0.06);
      let x = this.lastSpine.x + step.dx;
      if (x > limit || x < -limit) x = this.lastSpine.x - (x - this.lastSpine.x); // 벽 끝에서 되돌아옴
      x = Math.max(-limit, Math.min(limit, x));
      const y = this.lastSpine.y + step.gap;
      const kind: HoldKind = rng() < crimpChance(d) ? 'crimp' : 'jug';
      added.push({ id: this.nextId++, x, y, kind, spine: true });
      // 발 홀드: 높을수록 드물어져 팔로 버티는 시간이 늘어난다.
      if (rng() < footChance(d)) {
        const fx = Math.max(-limit, Math.min(limit, x + (rng() * 2 - 1) * 0.5));
        added.push({ id: this.nextId++, x: fx, y: y - 1.3 - rng() * 0.5, kind: 'foot' });
      }
      this.lastSpine = { x, y };
    }

    // 2) 곁가지: 다른 길을 고를 수 있게 홀드를 더 뿌린다.
    // 등뼈 근처에만 둬서 곁가지에 올라도 길로 돌아올 수 있게 한다(벽 끝 막다른 곳 방지).
    const spineHere = added.filter((h) => h.spine);
    for (let i = 0; i < WALL.decoysPerChunk && spineHere.length > 0; i += 1) {
      const base = spineHere[Math.floor(rng() * spineHere.length)];
      const side = rng() < 0.5 ? -1 : 1;
      const x = Math.max(-limit, Math.min(limit, base.x + side * (0.6 + rng() * (WALL.decoyOffsetMax - 0.6))));
      const y = base.y + (rng() * 2 - 1) * 0.4;
      if (y < WALL.startHoldY + 0.6 || y < bottom) continue;
      const tooClose = [...this.holds, ...added].some((h) => Math.hypot(h.x - x, h.y - y) < 0.5);
      if (tooClose) continue;
      const kind: HoldKind = rng() < crimpChance(difficultyAt(y)) ? 'crimp' : 'jug';
      added.push({ id: this.nextId++, x, y, kind });
    }

    this.holds.push(...added);
    return added;
  }
}

function footChance(d: number): number {
  return WALL.footChanceStart + (WALL.footChanceEnd - WALL.footChanceStart) * d;
}

function crimpChance(d: number): number {
  return WALL.crimpChanceStart + (WALL.crimpChanceEnd - WALL.crimpChanceStart) * d;
}

/** 점 (x, y)에서 가장 가까운 홀드(최대 거리 안). filter로 고를 홀드를 좁힌다. */
export function nearestHold(holds: readonly Hold[], x: number, y: number, maxDist: number, filter?: (h: Hold) => boolean): Hold | null {
  let best: Hold | null = null;
  let bestDist = maxDist;
  for (const h of holds) {
    if (filter && !filter(h)) continue;
    const d = Math.hypot(h.x - x, h.y - y);
    if (d <= bestDist) {
      best = h;
      bestDist = d;
    }
  }
  return best;
}
