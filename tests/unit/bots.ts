// 시험용 봇: 실제 규칙 코드(src/logic)를 그대로 돌려 "오를 수 있는지"와 밸런스를 숫자로 본다.
import { GRADES, type Grade } from '../../src/config.ts';
import { Climb } from '../../src/logic/climb.ts';
import { buildGradeRoute } from '../../src/logic/grades.ts';
import { canHand, EndlessWall, type Hold } from '../../src/logic/wall.ts';

export const DT = 1 / 120;

/** 봇이 옆으로 비켜 갈 때 떠난 홀드(되돌아가지 않게) */
const visited = new WeakMap<Climb, number[]>();

export interface BotResult {
  height: number;
  seconds: number;
  status: string;
  failReason: string | null;
  moves: number;
  dynos: number;
}

/**
 * 사람처럼 오르는 봇: 흔들림이 잦아들면 다음 홀드를 누른다.
 * 힘이 모자라면 쉴 수 있는 자세(두 손 큰 홀드 + 발)에서 쉬고, 닿는 곳이 없으면 뛰어 잡는다.
 */
export function botTap(c: Climb, holds: readonly Hold[]): Hold | null {
  if (c.busy || c.status !== 'climbing') return null;
  if (c.speed > 0.7) return null;
  const [l, r] = c.hands;
  if (!l || !r) {
    // 빈 손: 가장 가까운 잡을 홀드로
    const held = l ?? r;
    const near = holds.filter((h) => canHand(h) && held && Math.hypot(h.x - held.x, h.y - held.y) < 1.5).sort((a, b) => b.y - a.y);
    return near[0] ?? held ?? null;
  }
  const top = l.kind === 'top' ? l : r.kind === 'top' ? r : null;
  if (top) return top; // 두 손 모으기
  if (c.resting && c.stamina < 92) return null;
  const low = Math.min(l.y, r.y);
  const high = Math.max(l.y, r.y);
  const recent = visited.get(c) ?? [];
  visited.set(c, recent);
  const statics: { h: Hold; score: number }[] = [];
  const dynos: Hold[] = [];
  for (const h of holds) {
    // 막다른 곳이면 옆이나 조금 아래로도 간다(방금 떠난 홀드로는 되돌아가지 않음)
    if (!canHand(h) || h.y <= low - 0.8 || h.y > high + 2.6 || h.id === l.id || h.id === r.id) continue;
    const plan = c.plan(h);
    if (!plan || 'deny' in plan) continue;
    if (plan.dyno) {
      if (h.y > high + 0.3) dynos.push(h);
    } else if (h.y > low + 0.05 || !recent.includes(h.id)) {
      statics.push({ h, score: h.y + (h.kind === 'top' ? 100 : h.kind === 'jug' ? 0.3 : 0) });
    }
  }
  statics.sort((a, b) => b.score - a.score);
  const upward = statics.filter((s) => s.h.y > low + 0.05);
  if (upward.length === 0 && dynos.length === 0 && statics[0]) {
    recent.push(l.id, r.id);
    if (recent.length > 8) recent.splice(0, recent.length - 8);
    return statics[0].h;
  }
  if (upward[0]) {
    // 힘이 너무 적으면 작은 홀드 대신 큰 홀드
    if (c.stamina < 40) {
      const jug = upward.find((s) => s.h.kind !== 'crimp');
      if (jug) return jug.h;
    }
    return upward[0].h;
  }
  dynos.sort((a, b) => a.y - b.y);
  if (!dynos[0]) return null;
  // 뛰기 전에 힘을 채운다: 쉴 수 있으면 쉬고, 아니면 두 손을 큰 홀드에 모은다
  if (c.stamina < 85) {
    if (c.resting) return null;
    const jugHand = [l, r].find((h) => h.kind !== 'crimp');
    if (jugHand && l.id !== r.id) return jugHand;
  }
  // 쉴 수 없으면 힘이 더 빠지기 전에 뛴다
  return c.stamina > 30 ? dynos[0] : null;
}

function play(c: Climb, holds: () => readonly Hold[], wall: EndlessWall | null, seconds: number): BotResult {
  let t = 0;
  let moves = 0;
  let dynos = 0;
  let think = 0;
  while (t < seconds && c.status === 'climbing') {
    if (wall) {
      wall.ensureUpTo(c.p.y + 20);
      wall.dropBelow(c.p.y - 12);
    }
    let tap: Hold | null = null;
    think -= DT;
    const f = c.flight;
    if (f?.target && f.t >= f.tApex - 0.02) {
      // 다이노: 꼭짓점에서 누른다
      tap = f.target;
    } else if (think <= 0) {
      tap = botTap(c, holds());
      think = 0.12; // 사람 반응 시간
    }
    const ev = c.update(DT, tap);
    if (ev.includes('grab') || ev.includes('match')) moves += 1;
    if (ev.includes('dyno')) dynos += 1;
    t += DT;
  }
  return { height: c.height, seconds: t, status: c.status, failReason: c.failReason, moves, dynos };
}

export function playEndless(seed: number, seconds: number): BotResult {
  const wall = new EndlessWall(seed);
  wall.ensureUpTo(20);
  const holds = () => wall.holds;
  return play(new Climb(holds, { autoFeet: true }), holds, wall, seconds);
}

export function playHolds(holds: readonly Hold[], seconds: number): BotResult {
  const get = () => holds;
  return play(new Climb(get, { autoFeet: true }), get, null, seconds);
}

export function playGrade(grade: Grade, seconds = 300): BotResult {
  return playHolds(buildGradeRoute(grade), seconds);
}

export { GRADES };
