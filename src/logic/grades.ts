import { GRADES, PHYS, WALL, type Grade } from '../config.ts';
import { createSeededRandom } from '../utils/random.ts';
import type { Hold, HoldKind } from './wall.ts';

/** 쉬는 곳(큰 홀드 + 발 홀드) 간격(m) */
const GRADE_REST_EVERY = 3;

/** 다른 문제 홀드 색(장식). 루트 색과 같으면 건너뛴다. */
const OTHER_COLORS = ['#f4efe6', '#ffd23f', '#ff8a3d', '#35d0a5', '#3f7fe0', '#ff4f5e', '#9b5de5', '#2b2440'];

/** (가로 dx, 세로 gap) 한 걸음을 '가로지르는 손'으로도 maxD 안에 들게 줄인다. */
export function fitStep(dx: number, gap: number, maxD: number): { dx: number; gap: number } {
  const d = Math.hypot(Math.abs(dx) + PHYS.shoulderSpan, gap);
  if (d <= maxD) return { dx, gap };
  const k = maxD / d;
  const ax = Math.max(0, (Math.abs(dx) + PHYS.shoulderSpan) * k - PHYS.shoulderSpan);
  return { dx: Math.sign(dx) * ax, gap: gap * k };
}

export function gradeById(id: string): Grade | undefined {
  return GRADES.find((g) => g.id === id);
}

/**
 * 색깔 난이도 루트를 만든다. 같은 등급은 늘 같은 루트(시드 고정).
 * 등뼈: 다음 홀드는 앞 홀드에서 손이 닿는다(뛰어 잡기 자리만 일부러 멀다).
 */
export function buildGradeRoute(grade: Grade): Hold[] {
  const rng = createSeededRandom(grade.seed);
  const limit = WALL.halfWidth - 0.5;
  const holds: Hold[] = [];
  let id = 0;
  const push = (x: number, y: number, kind: HoldKind, extra: Partial<Hold> = {}): Hold => {
    const h: Hold = { id: id++, x, y, kind, color: grade.color, ...extra };
    holds.push(h);
    return h;
  };

  // 시작: 두 손 큰 홀드 + 발 홀드 둘
  push(-0.25, WALL.startHoldY, 'jug', { spine: true });
  let last = push(0.3, WALL.startHoldY + 0.12, 'jug', { spine: true });
  push(-0.3, 0.75, 'foot');
  push(0.45, 0.85, 'foot');

  // 뛰어 잡기 자리: 루트 중간쯤에 고르게
  const dynoAt = Array.from({ length: grade.dynos }, (_, i) => WALL.startHoldY + 2 + ((grade.height - 4) * (i + 0.5)) / grade.dynos);
  const topY = grade.height;
  let lastRestY: number = WALL.startHoldY;
  /** 홀드 h를 잡고 매달렸을 때 엉덩이 아래에 오는 발 홀드 */
  const addRestFoot = (h: Hold): void => {
    const fx = Math.max(-limit, Math.min(limit, h.x + (rng() < 0.5 ? -0.25 : 0.25)));
    const fy = h.y - 1.55;
    if (!holds.some((o) => Math.hypot(o.x - fx, o.y - fy) < 0.3)) push(fx, fy, 'foot');
  };
  while (last.y < topY - 0.3) {
    const dyno = dynoAt.length > 0 && last.y >= dynoAt[0];
    if (dyno) {
      dynoAt.shift();
      // 뛰기 전 홀드는 큰 홀드 + 발 홀드: 두 손 모아 쉬고 힘을 채운 뒤 뛸 수 있게
      last.kind = 'jug';
      last.rest = true;
      addRestFoot(last);
    }
    let gap = dyno ? 1.85 + rng() * 0.25 : grade.gapMin + rng() * (grade.gapMax - grade.gapMin);
    let dx = (rng() * 2 - 1) * (dyno ? 0.4 : grade.shift);
    // 손이 닿는 거리 안으로(뛰어 잡기 자리는 손 닿는 거리 밖, 뛰어 잡기 거리 안)
    // 어느 손으로 가든 닿게: 몸을 가로지르는 손(어깨 폭만큼 손해)으로 재도 닿는 거리
    const maxD = dyno ? PHYS.dynoReach - 0.15 : PHYS.staticReach - 0.06;
    const fit = fitStep(dx, gap, maxD);
    dx = fit.dx;
    gap = fit.gap;
    let x = last.x + dx;
    if (x > limit || x < -limit) x = last.x - dx;
    x = Math.max(-limit, Math.min(limit, x));
    const y = Math.min(topY, last.y + gap);
    const isTop = y >= topY - 0.3;
    // 뛰어 잡기는 받는 홀드를 큰 홀드로(받아 내기 공정하게)
    // 쉬는 곳: 실제 루트처럼 3m쯤마다 큰 홀드와 발 홀드를 둔다
    const rest = !isTop && y - lastRestY >= GRADE_REST_EVERY;
    const kind: HoldKind = isTop ? 'top' : dyno || rest ? 'jug' : rng() < grade.crimp ? 'crimp' : 'jug';
    last = push(x, isTop ? topY : y, kind, { spine: true });
    if (rest) {
      last.rest = true;
      lastRestY = y;
      addRestFoot(last);
    }
    if (!isTop && rng() < grade.feet) push(Math.max(-limit, Math.min(limit, x + (rng() * 2 - 1) * 0.5)), y - 1.3 - rng() * 0.5, 'foot');
  }

  // 다른 문제 홀드(다른 색, 잡을 수 없음): 실제 클라이밍장처럼 벽을 채운다.
  const others = OTHER_COLORS.filter((c) => c !== grade.color);
  const count = Math.round(grade.height * 2.6);
  for (let i = 0; i < count * 3 && holds.filter((h) => h.off).length < count; i += 1) {
    const x = (rng() * 2 - 1) * (WALL.halfWidth - 0.4);
    const y = 0.6 + rng() * (grade.height + 1);
    if (holds.some((h) => Math.hypot(h.x - x, h.y - y) < 0.55)) continue;
    const kind: HoldKind = rng() < 0.35 ? 'crimp' : rng() < 0.2 ? 'foot' : 'jug';
    push(x, y, kind, { color: others[Math.floor(rng() * others.length)], off: true });
  }
  return holds;
}
