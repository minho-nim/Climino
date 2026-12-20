// 시험용 봇: 실제 규칙 코드(src/logic)를 그대로 돌려 "오를 수 있는지"와 밸런스를 숫자로 본다.
import { GRAVITY, JUMP } from '../../src/config.ts';
import { EMPTY_INPUT, JumpMode, ReachMode, SwingMode, type ClimbMode, type ModeInput } from '../../src/logic/modes.ts';
import { EndlessWall, type Hold } from '../../src/logic/wall.ts';

export const DT = 1 / 60;

export interface BotResult {
  height: number;
  seconds: number;
  status: string;
  failReason: string | null;
}

function run(mode: ClimbMode, wall: EndlessWall | null, seconds: number, brain: () => ModeInput): BotResult {
  let t = 0;
  while (t < seconds && mode.status === 'climbing') {
    if (wall) {
      wall.ensureUpTo(mode.pose.body.y + 20);
      wall.dropBelow(mode.pose.body.y - 12);
    }
    mode.update(DT, brain());
    t += DT;
  }
  return { height: mode.height, seconds: t, status: mode.status, failReason: mode.failReason };
}

// ── 잡기 봇: 쉴 수 있으면 쉬고, 닿는 홀드 중 가장 높은 곳으로 낮은 손을 옮긴다.
export function reachBot(mode: ReachMode, holds: () => readonly Hold[]): () => ModeInput {
  let cooldown = 0;
  return () => {
    cooldown -= DT;
    if (cooldown > 0) return EMPTY_INPUT;
    const [a, b] = mode.hands;
    const resting = a.kind !== 'crimp' && b.kind !== 'crimp' && a.id !== b.id && Math.abs(a.y - b.y) <= 1.0;
    if (resting && mode.stamina < 95) return EMPTY_INPUT;
    const low = Math.min(a.y, b.y);
    const options = holds()
      .filter((h) => h.y > low + 0.1)
      .map((h) => ({ h, plan: mode.plan(h) }))
      .filter((o) => o.plan && !o.plan.dyno)
      .sort((x, y) => y.h.y - x.h.y);
    const dynos = holds()
      .filter((h) => h.y > Math.max(a.y, b.y) + 0.1)
      .map((h) => ({ h, plan: mode.plan(h) }))
      .filter((o) => o.plan)
      .sort((x, y) => x.h.y - y.h.y);
    const pick = options[0] ?? (mode.stamina > 40 ? dynos[0] : undefined);
    cooldown = 0.3;
    return pick ? { ...EMPTY_INPUT, tapHold: pick.h } : EMPTY_INPUT;
  };
}

// ── 흔들기 봇: "지금 놓으면 더 높은 홀드에 걸리는지" 미리 계산해 보고, 걸리면 놓는다. 아니면 흔든다.
function cloneSwing(m: SwingMode): SwingMode {
  const c = Object.assign(Object.create(Object.getPrototypeOf(m)), m) as SwingMode;
  c.ignore = m.ignore ? { ...m.ignore } : null;
  c.pos = { ...m.pos };
  c.vel = { ...m.vel };
  (c as { pose: SwingMode["pose"] }).pose = { body: { ...m.pose.body }, handL: { ...m.pose.handL }, handR: { ...m.pose.handR }, airborne: m.pose.airborne };
  return c;
}

export function swingBot(mode: SwingMode): () => ModeInput {
  let dir = 1;
  return () => {
    if (!mode.hold) return EMPTY_INPUT;
    const fromY = mode.hold.y;
    const sim = cloneSwing(mode);
    sim.update(DT, { ...EMPTY_INPUT, release: true });
    for (let i = 0; i < 150 && !sim.hold && sim.status === 'climbing'; i += 1) sim.update(DT, EMPTY_INPUT);
    if (sim.hold && (sim.hold.kind === 'top' || sim.hold.y > fromY + 0.25)) return { ...EMPTY_INPUT, release: true };
    if (mode.grip < 0.4) return { ...EMPTY_INPUT, release: true }; // 어차피 미끄러질 때
    // 공명: 움직이는 방향으로 민다.
    if (Math.abs(mode.angVel) > 0.05) dir = Math.sign(mode.angVel);
    return { ...EMPTY_INPUT, left: dir < 0, right: dir > 0 };
  };
}

// ── 점프 봇: 올라가는 동안 닿을 수 있는 가장 높은 발판을 골라 그쪽으로 움직인다.
export function jumpBot(mode: JumpMode, holds: () => readonly Hold[]): () => ModeInput {
  let target: Hold | null = null;
  let lastVy = 0;
  return () => {
    const { feet, vel } = mode;
    if (vel.y > 0 && lastVy <= 0) target = null; // 새로 튀어 오름
    lastVy = vel.y;
    if (!target) {
      const apex = feet.y + (vel.y * vel.y) / (2 * GRAVITY);
      let best: Hold | null = null;
      for (const h of holds()) {
        if (mode.broken.has(h.id)) continue;
        if (h.y <= feet.y + 0.3 || h.y > apex - 0.15) continue;
        const disc = vel.y * vel.y - 2 * GRAVITY * (h.y - feet.y);
        if (disc < 0) continue;
        const tLand = (vel.y + Math.sqrt(disc)) / GRAVITY;
        if (Math.abs(h.x - feet.x) - JUMP.ledgeHalfWidth * 0.5 > JUMP.moveSpeed * tLand * 0.8) continue;
        if (!best || h.y > best.y) best = h;
      }
      target = best;
    }
    if (!target) return EMPTY_INPUT;
    const dx = target.x - feet.x;
    return { ...EMPTY_INPUT, left: dx < -0.08, right: dx > 0.08 };
  };
}

export function playEndless(kind: 'reach' | 'swing' | 'jump', seed: number, seconds: number): BotResult {
  const wall = new EndlessWall(seed);
  wall.ensureUpTo(20);
  const holds = () => wall.holds;
  if (kind === 'reach') {
    const m = new ReachMode(holds);
    return run(m, wall, seconds, reachBot(m, holds));
  }
  if (kind === 'swing') {
    const m = new SwingMode(holds);
    return run(m, wall, seconds, swingBot(m));
  }
  const m = new JumpMode(holds);
  return run(m, wall, seconds, jumpBot(m, holds));
}

export function playRoute(mode: ClimbMode, holds: () => readonly Hold[], seconds: number): BotResult {
  const brain =
    mode instanceof ReachMode ? reachBot(mode, holds) : mode instanceof SwingMode ? swingBot(mode) : jumpBot(mode as JumpMode, holds);
  return run(mode, null, seconds, brain);
}
