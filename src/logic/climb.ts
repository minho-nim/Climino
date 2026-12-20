import { GRAVITY, PHYS, WALL } from '../config.ts';
import { canFoot, canHand, type Hold } from './wall.ts';

/**
 * 등반가 물리. 몸통 중심을 질량 하나로 보고
 * - 중력으로 떨어지고,
 * - 잡은 손은 팔 길이만큼만 늘어나는 줄(넘으면 당겨 올림),
 * - 디딘 발은 몸을 밀어 올리는 다리 용수철,
 * - 손에 걸리는 부담(몸무게 배율)이 클수록 힘이 빨리 빠지고, 너무 크면 손이 미끄러진다.
 * 발이 빠지면 그네처럼 흔들리고, 멀리 있는 홀드는 몸을 던져(포물선) 잡는다.
 */

export type Status = 'climbing' | 'fallen' | 'topped';
export type FailReason = 'stamina' | 'slip' | 'missed' | null;

export interface Vec2 {
  x: number;
  y: number;
}

/** 그리기에 필요한 자세. */
export interface Pose {
  body: Vec2;
  handL: Vec2;
  handR: Vec2;
  /** 발 위치(디딘 곳). null이면 늘어뜨림. */
  feet: [Vec2 | null, Vec2 | null];
  /** 몸을 던져 날거나 떨어지는 중 */
  airborne: boolean;
}

export type ClimbEvent =
  | 'grab'
  | 'match'
  | 'dyno'
  | 'catch'
  | 'tooFar'
  | 'offRoute'
  | 'footOnly'
  | 'needMatch'
  | 'footCut'
  | 'slipping'
  | 'slip'
  | 'fall'
  | 'top';

export type Plan = { hand: 0 | 1; dyno: boolean } | { deny: 'tooFar' | 'offRoute' | 'footOnly' } | null;

const v = (x: number, y: number): Vec2 => ({ x, y });
const SIDE = [-1, 1] as const;

/** 남은 손 stay에서 손 hand로 target을 잡을 때의 거리(어깨 폭 반영). PHYS.staticReach와 비교한다. */
export function reachDistance(stay: Vec2, target: Vec2, hand: 0 | 1): number {
  return Math.hypot(target.x - stay.x - SIDE[hand] * PHYS.shoulderSpan, target.y - stay.y);
}

function capacity(h: Hold): number {
  return h.kind === 'crimp' ? PHYS.capCrimp : PHYS.capJug;
}

export class Climb {
  status: Status = 'climbing';
  failReason: FailReason = null;
  stamina: number = PHYS.staminaMax;
  /** [왼손, 오른손]. null이면 빈 손(옮기는 중·날아가는 중·미끄러짐). */
  hands: [Hold | null, Hold | null];
  feet: [Hold | null, Hold | null] = [null, null];
  readonly p: Vec2;
  readonly vel: Vec2 = v(0, 0);
  /** 마지막으로 계산한 손 부담(몸무게 배율). 화면·시험용. */
  armLoad = 0;
  effort: [number, number] = [0, 0];
  /** 지금 쉬면서 힘이 차오르는 자세인지(두 손 큰 홀드 + 부담 작음). */
  resting = false;
  moving: { hand: 0 | 1; target: Hold; from: Vec2; fromHold: Hold | null; t: number; dur: number } | null = null;
  flight: { t: number; tApex: number; target: Hold; launchY: number } | null = null;
  readonly pose: Pose;

  private readonly holds: () => readonly Hold[];
  private pending: Hold | null = null;
  private footTimer = 0;
  private slipT: [number, number] = [0, 0];
  private readonly startY: number;
  private best = 0;
  private warnedMatch = false;
  private readonly footPos: [Vec2 | null, Vec2 | null] = [null, null];

  constructor(holds: () => readonly Hold[]) {
    this.holds = holds;
    const start = [...holds()].filter(canHand).sort((a, b) => a.y - b.y).slice(0, 2);
    const a = start[0];
    const b = start[1] ?? start[0];
    this.hands = a.x <= b.x ? [a, b] : [b, a];
    this.startY = Math.min(a.y, b.y);
    this.p = v((a.x + b.x) / 2, Math.min(a.y, b.y) - PHYS.shoulderY - PHYS.armLen * 0.95);
    this.pose = { body: v(0, 0), handL: v(0, 0), handR: v(0, 0), feet: [null, null], airborne: false };
    this.pickFeet();
    // 처음 자세가 자리 잡게 잠깐 돌린다(힘은 쓰지 않음).
    for (let i = 0; i < 120; i += 1) this.physics(1 / 120, []);
    this.vel.x = 0;
    this.vel.y = 0;
    this.syncPose(1);
  }

  /** 오른 높이(m): 잡은 손 중 가장 높은 홀드 기준. */
  get height(): number {
    return this.best;
  }

  get meter(): number {
    return this.stamina / PHYS.staminaMax;
  }

  get speed(): number {
    return Math.hypot(this.vel.x, this.vel.y);
  }

  get busy(): boolean {
    return this.moving !== null || this.flight !== null;
  }

  /** 이 홀드를 누르면 어떻게 되는지: 어느 손이 가는지, 뛰어 잡기인지, 못 가는지. */
  plan(target: Hold): Plan {
    if (target.off) return { deny: 'offRoute' };
    if (!canHand(target)) return { deny: 'footOnly' };
    if (this.status !== 'climbing' || this.flight) return null;
    const [l, r] = this.hands;
    if (l?.id === target.id && r?.id === target.id) return null;
    const options: { hand: 0 | 1; dist: number; lower: number; stayCap: number }[] = [];
    for (const hand of [0, 1] as const) {
      const mine = this.hands[hand];
      if (mine?.id === target.id) continue;
      const stay = this.hands[hand === 0 ? 1 : 0];
      // 남은 손이 없으면(두 손 다 비면) 몸에서 잰다
      const from = stay ?? v(this.p.x, this.p.y + PHYS.shoulderY + PHYS.armLen);
      // 어깨 폭: 옮기는 손 쪽으로 뻗으면 0.3m 더 닿고, 몸을 가로질러 뻗으면 그만큼 덜 닿는다
      const dist = stay ? reachDistance(stay, target, hand) : Math.hypot(target.x - from.x, target.y - from.y);
      if (dist > PHYS.dynoReach) continue;
      // 빈 손이 있으면 그 손을 먼저 쓴다
      options.push({ hand, dist, lower: mine ? mine.y : -Infinity, stayCap: stay ? capacity(stay) : 0 });
    }
    // 닿는 쪽 먼저, 그다음 큰 홀드를 잡은 손을 남기고(작은 홀드에 한 손으로 매달리지 않게), 그다음 낮은 손
    options.sort(
      (a, b) =>
        Number(a.dist > PHYS.staticReach) - Number(b.dist > PHYS.staticReach) ||
        b.stayCap - a.stayCap ||
        a.lower - b.lower ||
        // 같은 높이면 목표 쪽 손
        Math.abs(target.x - (this.hands[a.hand]?.x ?? 0) ) - Math.abs(target.x - (this.hands[b.hand]?.x ?? 0)),
    );
    const pick = options[0];
    if (!pick) return { deny: 'tooFar' };
    return { hand: pick.hand, dyno: pick.dist > PHYS.staticReach };
  }

  /** dt는 1/120초 이하로 나눠 부른다. tap: 이번에 누른 홀드. */
  update(dt: number, tap: Hold | null): ClimbEvent[] {
    const events: ClimbEvent[] = [];
    if (this.status === 'fallen') {
      this.fallStep(dt);
      this.syncPose(dt);
      return events;
    }
    if (tap) this.pending = tap;
    if (this.status === 'climbing' && this.pending && !this.busy) {
      const target = this.pending;
      this.pending = null;
      this.act(target, events);
    }

    this.physics(dt, events);

    if (this.moving) {
      const m = this.moving;
      m.t += dt;
      const sx = this.p.x + SIDE[m.hand] * 0.15;
      const sy = this.p.y + PHYS.shoulderY;
      const near = Math.hypot(m.target.x - sx, m.target.y - sy) <= PHYS.armLen + PHYS.stretch;
      if (m.t >= PHYS.moveMaxTime && !near) {
        // 몸이 못 따라왔다: 손을 원래 홀드로 되돌린다(이미 너무 멀면 빈손)
        this.moving = null;
        const back = m.fromHold;
        const reachBack = back && Math.hypot(back.x - sx, back.y - sy) <= PHYS.armLen + PHYS.stretch;
        this.hands[m.hand] = reachBack ? back : null;
        events.push('tooFar');
      } else if (m.t >= m.dur && near) {
        this.moving = null;
        const other = this.hands[m.hand === 0 ? 1 : 0];
        this.hands[m.hand] = m.target;
        this.slipT[m.hand] = 0;
        events.push(other?.id === m.target.id ? 'match' : 'grab');
        this.afterGrab(events);
        this.footTimer = 0.08; // 손이 올라가면 곧 발도 옮긴다
      }
    }

    if (this.flight) this.flightStep(dt, events);

    if (this.status === 'climbing' && !this.flight) {
      this.footTimer -= dt;
      if (this.footTimer <= 0) {
        this.footTimer = PHYS.footEvery;
        // 크게 흔들리는 동안에는 발을 못 붙인다(몸을 끌어올리는 중에는 발을 따라 올린다)
        if (this.speed < 1.2 || this.moving) this.pickFeet();
      }
      this.gripStep(dt, events);
    }
    this.syncPose(dt);
    return events;
  }

  // ───────── 행동 ─────────

  private act(target: Hold, events: ClimbEvent[]): void {
    const plan = this.plan(target);
    if (!plan) return;
    if ('deny' in plan) {
      events.push(plan.deny);
      return;
    }
    if (plan.dyno) {
      this.launch(target);
      events.push('dyno');
      return;
    }
    const hand = plan.hand;
    const fromHold = this.hands[hand];
    const from = fromHold ? v(fromHold.x, fromHold.y) : this.handRest(hand);
    const dist = Math.hypot(target.x - from.x, target.y - from.y);
    this.hands[hand] = null;
    this.slipT[hand] = 0;
    this.stamina -= PHYS.moveCost;
    this.moving = { hand, target, from, fromHold, t: 0, dur: PHYS.handMoveBase + PHYS.handMovePerM * dist };
  }

  /** 몸을 던진다: 꼭짓점에서 손이 홀드에 닿도록 포물선 속도를 계산. 힘이 없으면 덜 뜬다. */
  private launch(target: Hold): void {
    const reachUp = PHYS.shoulderY + PHYS.armLen + PHYS.stretch * 0.5;
    const dx = target.x - this.p.x;
    const need = target.y - reachUp - this.p.y;
    const power = 0.6 + 0.4 * Math.max(0, this.stamina) / PHYS.staminaMax;
    const tMin = Math.abs(dx) / PHYS.dynoMaxVx;
    const riseMin = 0.5 * GRAVITY * tMin * tMin;
    const rise = Math.min(Math.max(need + 0.06, riseMin, 0.15), PHYS.dynoRise * power);
    const vy = Math.sqrt(2 * GRAVITY * rise);
    const tApex = vy / GRAVITY;
    const vx = Math.max(-PHYS.dynoMaxVx, Math.min(PHYS.dynoMaxVx, dx / Math.max(0.2, tApex)));
    this.vel.x = vx;
    this.vel.y = vy;
    this.stamina -= PHYS.dynoCost;
    this.hands = [null, null];
    this.feet = [null, null];
    this.slipT = [0, 0];
    this.moving = null;
    this.flight = { t: 0, tApex, target, launchY: this.p.y };
  }

  private flightStep(dt: number, events: ClimbEvent[]): void {
    const f = this.flight!;
    f.t += dt;
    const sx = this.p.x;
    const sy = this.p.y + PHYS.shoulderY;
    const d = Math.hypot(f.target.x - sx, f.target.y - sy);
    if (d <= PHYS.armLen + PHYS.stretch && this.speed <= PHYS.catchSpeed) {
      this.flight = null;
      this.hands = [f.target, f.target];
      events.push('catch');
      this.afterGrab(events);
      this.footTimer = 0.25;
      return;
    }
    if (f.t > f.tApex + PHYS.catchWindow) {
      this.flight = null;
      this.fall('missed', events);
    }
  }

  private afterGrab(events: ClimbEvent[]): void {
    const [l, r] = this.hands;
    const top = Math.max(l?.y ?? -Infinity, r?.y ?? -Infinity);
    this.best = Math.max(this.best, top - this.startY);
    const onTop = [l, r].filter((h) => h?.kind === 'top').length;
    if (onTop === 2) {
      this.status = 'topped';
      this.vel.x = 0;
      events.push('top');
    } else if (onTop === 1 && !this.warnedMatch) {
      this.warnedMatch = true;
      events.push('needMatch');
    }
  }

  private fall(reason: Exclude<FailReason, null>, events: ClimbEvent[]): void {
    if (this.status !== 'climbing') return;
    this.status = 'fallen';
    this.failReason = reason;
    this.hands = [null, null];
    this.feet = [null, null];
    this.moving = null;
    this.flight = null;
    events.push('fall');
  }

  // ───────── 물리 ─────────

  private physics(dt: number, events: ClimbEvent[]): void {
    const p = this.p;
    const vel = this.vel;
    let ax = 0;
    let ay = -GRAVITY;
    let footSupport = 0;
    let legUp = 0;

    for (const i of [0, 1] as const) {
      const f = this.feet[i];
      if (!f) continue;
      const hx = p.x + SIDE[i] * 0.1;
      const hy = p.y - PHYS.hipY;
      const dx = hx - f.x;
      const dy = hy - (f.y + 0.09);
      const len = Math.hypot(dx, dy);
      if (len > PHYS.legLen + PHYS.footCutSlack || dy < -0.05) {
        this.feet[i] = null;
        events.push('footCut');
        continue;
      }
      if (len < PHYS.legLen && len > 1e-3) {
        const nx = dx / len;
        const ny = dy / len;
        const vn = vel.x * nx + vel.y * ny;
        const force = Math.max(0, PHYS.legStiff * (PHYS.legLen - len) - PHYS.legDamp * vn);
        ax += nx * force;
        ay += ny * force;
        legUp += Math.max(0, ny * force);
      }
      // 발이 받쳐 주는 몫: 엉덩이 바로 아래일수록, 다리가 덜 늘어날수록 크다(한 발 최대 40%)
      const under = Math.max(0, 1 - Math.abs(dx) / 0.9);
      const ext = len <= PHYS.legLen ? 1 : Math.max(0, 1 - (len - PHYS.legLen) / PHYS.footCutSlack);
      footSupport += PHYS.footShare * under * ext;
    }

    const anyFoot = this.feet[0] !== null || this.feet[1] !== null;
    const anyHand = this.hands[0] !== null || this.hands[1] !== null;

    // 손을 뻗는 동안: 남은 손과 발로 몸을 새 홀드 쪽으로 끌어올린다(중력을 이기고 + 목표로 가속).
    let drive = 0;
    if (this.moving && anyHand) {
      const m = this.moving;
      const tx = m.target.x - SIDE[m.hand] * 0.15;
      const ty = m.target.y - PHYS.shoulderY - PHYS.armLen * 0.8;
      let dx = PHYS.driveK * (tx - p.x) - PHYS.driveD * vel.x;
      let dy = PHYS.driveK * (ty - p.y) - PHYS.driveD * vel.y;
      const mag = Math.hypot(dx, dy);
      if (mag > PHYS.driveMax) {
        dx *= PHYS.driveMax / mag;
        dy *= PHYS.driveMax / mag;
      }
      // 중력을 이기는 몫: 다리 용수철이 실제로 밀어 주는 만큼은 빼고 팔·몸통이 낸다
      ax += dx;
      ay += dy + Math.max(0, GRAVITY - legUp);
      drive = Math.hypot(dx, dy) / GRAVITY;
    }
    // 몸을 옮기는 중에는 drive가 흔들림을 잡으므로 벽 저항은 공기 저항만큼만
    const damp = this.flight || !anyHand || this.moving ? PHYS.airDrag : anyFoot ? PHYS.wallDampFeet : PHYS.wallDampHang;
    ax -= vel.x * damp;
    ay -= vel.y * damp;
    vel.x += ax * dt;
    vel.y += ay * dt;

    // 팔(속도): 팔 길이보다 멀면 근육이 몸을 끌어당긴다. 가까워질수록 천천히(튕겨 오르지 않음).
    for (let iter = 0; iter < 2; iter += 1) {
      for (const i of [0, 1] as const) {
        const arm = this.armVector(i);
        // 몸을 옮기는 중에는 drive가 맡고, 손이 어깨보다 낮으면 팔이 몸을 끌어내리지 않는다
        if (!arm || arm.len <= PHYS.armLen || this.moving || arm.ny > 0) continue;
        const want = -Math.min(PHYS.pullSpeed, (arm.len - PHYS.armLen) * PHYS.pullK);
        const vr = vel.x * arm.nx + vel.y * arm.ny;
        if (vr > want) {
          vel.x += arm.nx * (want - vr);
          vel.y += arm.ny * (want - vr);
        }
      }
    }

    const prevX = p.x;
    const prevY = p.y;
    p.x += vel.x * dt;
    p.y += vel.y * dt;

    // 팔(자리): 팔+어깨를 다 뻗은 길이(armLen + stretch)보다는 절대 멀어질 수 없다.
    for (let iter = 0; iter < 3; iter += 1) {
      for (const i of [0, 1] as const) {
        const arm = this.armVector(i);
        if (!arm) continue;
        const hard = arm.len - (PHYS.armLen + PHYS.stretch);
        if (hard <= 0) continue;
        p.x -= arm.nx * hard;
        p.y -= arm.ny * hard;
      }
    }

    // 벽 끝과 바닥(매트)
    const limit = WALL.halfWidth - 0.2;
    if (p.x < -limit || p.x > limit) p.x = Math.max(-limit, Math.min(limit, p.x));
    if (p.y < PHYS.floorY) p.y = PHYS.floorY;
    // 빠르기는 실제로 움직인 거리로 다시 잰다(팔·벽에 막힌 몫은 사라진다)
    vel.x = (p.x - prevX) / dt;
    vel.y = (p.y - prevY) / dt;

    // 손 부담: 발이 받쳐 준 만큼 줄고, 손을 축으로 흔들리는 빠르기만큼(원심력) 는다.
    const nHands = (this.hands[0] ? 1 : 0) + (this.hands[1] ? 1 : 0);
    let swing = 0;
    if (nHands > 0 && !this.moving) {
      let ax2 = 0;
      let ay2 = 0;
      for (const h of this.hands) {
        if (!h) continue;
        ax2 += h.x / nHands;
        ay2 += h.y / nHands;
      }
      const rx = p.x - ax2;
      const ry = p.y + PHYS.shoulderY - ay2;
      const rl = Math.hypot(rx, ry) || 1;
      const vt = (vel.x * -ry + vel.y * rx) / rl; // 팔에 수직인 빠르기
      swing = (vt * vt) / (Math.max(0.4, rl) * GRAVITY);
    }
    this.armLoad = nHands === 0 ? 0 : Math.max(PHYS.wallMinLoad, 1 - Math.min(0.85, footSupport)) + swing * (anyFoot ? 0.3 : 1) + drive * PHYS.driveEffort;
    for (const i of [0, 1] as const) {
      const h = this.hands[i];
      this.effort[i] = h ? this.armLoad / nHands / capacity(h) : 0;
    }
  }

  /** 손 i에서 어깨까지: 길이와 방향(손 → 어깨). 빈 손이면 null. */
  private armVector(i: 0 | 1): { len: number; nx: number; ny: number } | null {
    const h = this.hands[i];
    if (!h) return null;
    const dx = this.p.x + SIDE[i] * 0.15 - h.x;
    const dy = this.p.y + PHYS.shoulderY - h.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    return { len, nx: dx / len, ny: dy / len };
  }

  /** 힘 소모·회복과 미끄러짐. */
  private gripStep(dt: number, events: ClimbEvent[]): void {
    const [l, r] = this.hands;
    if (!l && !r) {
      this.fall('slip', events);
      return;
    }
    const e2 = this.effort[0] ** 2 + this.effort[1] ** 2;
    const bothBig = l && r && l.kind !== 'crimp' && r.kind !== 'crimp';
    const resting = Boolean(bothBig) && Math.max(...this.effort) <= PHYS.restEffort && !this.moving;
    this.resting = resting;
    this.stamina += ((resting ? PHYS.restRegen : 0) - PHYS.pump * e2) * dt;
    this.stamina = Math.min(PHYS.staminaMax, this.stamina);
    if (this.stamina <= 0) {
      this.stamina = 0;
      this.fall('stamina', events);
      return;
    }
    const limit = PHYS.slipBase + PHYS.slipStamina * (this.stamina / PHYS.staminaMax);
    for (const i of [0, 1] as const) {
      if (!this.hands[i]) continue;
      if (this.effort[i] > limit) {
        if (this.slipT[i] === 0) events.push('slipping');
        this.slipT[i] += dt;
        if (this.slipT[i] >= PHYS.slipTime) {
          this.hands[i] = null;
          this.slipT[i] = 0;
          events.push('slip');
        }
      } else {
        this.slipT[i] = Math.max(0, this.slipT[i] - dt * 2);
      }
    }
    if (!this.hands[0] && !this.hands[1]) this.fall('slip', events);
  }

  private fallStep(dt: number): void {
    this.vel.y -= GRAVITY * dt;
    this.vel.x *= 1 - Math.min(1, PHYS.airDrag * dt);
    this.p.x += this.vel.x * dt;
    this.p.y += this.vel.y * dt;
    if (this.p.y < PHYS.floorY) {
      this.p.y = PHYS.floorY;
      this.vel.x = 0;
      this.vel.y = 0;
    }
  }

  /** 발 자리 고르기: 엉덩이 아래 다리가 닿는 홀드 중 높은 곳(구부린 다리가 더 잘 민다). */
  private pickFeet(): void {
    const hip = v(this.p.x, this.p.y - PHYS.hipY);
    const handIds = new Set([this.hands[0]?.id, this.hands[1]?.id]);
    const cand = this.holds().filter((h) => {
      if (!canFoot(h) || handIds.has(h.id)) return false;
      const dy = hip.y - (h.y + 0.09);
      return dy > 0.15 && Math.hypot(hip.x - h.x, dy) <= PHYS.legLen - 0.02;
    });
    for (const i of [0, 1] as const) {
      // 지금 발이 아직 버틸 만하면 그대로 둔다(발이 깜빡이며 바뀌지 않게)
      const cur = this.feet[i];
      if (cur) {
        const dy = hip.y - (cur.y + 0.09);
        if (dy > 0.1 && Math.hypot(hip.x - cur.x, dy) <= PHYS.legLen + PHYS.footCutSlack * 0.5) {
          const better = cand.some((h) => h.y > cur.y + 0.3);
          if (!better) continue;
        }
      }
      let best: Hold | null = null;
      let bestScore = -Infinity;
      for (const h of cand) {
        const side = (h.x - hip.x) * SIDE[i];
        const score = h.y - Math.abs(h.x - (hip.x + SIDE[i] * 0.2)) * 0.6 + (side > -0.1 ? 0.2 : 0);
        if (score > bestScore) {
          best = h;
          bestScore = score;
        }
      }
      this.feet[i] = best;
    }
  }

  // ───────── 그리기용 자세 ─────────

  private handRest(i: 0 | 1): Vec2 {
    return v(this.p.x + SIDE[i] * 0.3, this.p.y + PHYS.shoulderY - 0.35);
  }

  private syncPose(dt: number): void {
    const pose = this.pose;
    pose.body = v(this.p.x, this.p.y);
    const out: [Vec2, Vec2] = [v(0, 0), v(0, 0)];
    for (const i of [0, 1] as const) {
      const h = this.hands[i];
      const other = this.hands[i === 0 ? 1 : 0];
      if (h) {
        out[i] = v(h.x + (other?.id === h.id ? SIDE[i] * 0.08 : 0), h.y);
      } else if (this.moving && this.moving.hand === i) {
        const m = this.moving;
        const k = 1 - (1 - Math.min(1, m.t / m.dur)) ** 2;
        out[i] = v(m.from.x + (m.target.x - m.from.x) * k, m.from.y + (m.target.y - m.from.y) * k + Math.sin(k * Math.PI) * 0.12);
      } else if (this.flight) {
        const t = this.flight.target;
        const sx = this.p.x + SIDE[i] * 0.15;
        const sy = this.p.y + PHYS.shoulderY;
        const len = Math.hypot(t.x - sx, t.y - sy) || 1;
        const reach = Math.min(len, PHYS.armLen);
        out[i] = v(sx + ((t.x - sx) / len) * reach + SIDE[i] * 0.06, sy + ((t.y - sy) / len) * reach);
      } else if (this.status === 'fallen') {
        out[i] = v(this.p.x + SIDE[i] * 0.45, this.p.y + 0.55);
      } else {
        out[i] = this.handRest(i);
      }
    }
    pose.handL = out[0];
    pose.handR = out[1];
    // 발은 부드럽게 옮겨 디딘다
    const k = Math.min(1, dt * 14);
    for (const i of [0, 1] as const) {
      const f = this.feet[i];
      if (!f) {
        this.footPos[i] = null;
        continue;
      }
      const cur = this.footPos[i];
      this.footPos[i] = cur ? v(cur.x + (f.x - cur.x) * k, cur.y + (f.y - cur.y) * k) : v(f.x, f.y);
    }
    pose.feet = [this.footPos[0] ? { ...this.footPos[0] } : null, this.footPos[1] ? { ...this.footPos[1] } : null];
    pose.airborne = this.flight !== null || this.status === 'fallen';
  }
}
