import { GRAVITY, JUMP, REACH, SWING, WALL } from '../config.ts';
import { difficultyAt, nearestHold, type Hold } from './wall.ts';

export type ModeId = 'reach' | 'swing' | 'jump';
export const MODE_IDS: readonly ModeId[] = ['reach', 'swing', 'jump'];

export type Status = 'climbing' | 'fallen' | 'topped';
export type FailReason = 'stamina' | 'grip' | 'missed' | null;

export interface Vec2 {
  x: number;
  y: number;
}

/** 그리기에 필요한 자세. 모든 모드가 같은 모양으로 내놓는다. */
export interface Pose {
  body: Vec2;
  handL: Vec2;
  handR: Vec2;
  /** 0 = 매달림, 1 = 날거나 뛰는 중 */
  airborne: boolean;
}

/** 한 프레임 입력. tapHold·release는 그 프레임에만 true(누른 순간). */
export interface ModeInput {
  left: boolean;
  right: boolean;
  release: boolean;
  tapHold: Hold | null;
}

export type ModeEvent = 'grab' | 'dyno' | 'tooFar' | 'release' | 'land' | 'crumble' | 'slip' | 'fall' | 'top';

export interface ClimbMode {
  readonly id: ModeId;
  status: Status;
  failReason: FailReason;
  /** 오른 높이(m). 점수. */
  readonly height: number;
  /** 0~1. 잡기는 힘, 흔들기는 악력. 점프는 없음(null). */
  readonly meter: number | null;
  readonly pose: Pose;
  update(dt: number, input: ModeInput): ModeEvent[];
}

export const EMPTY_INPUT: ModeInput = { left: false, right: false, release: false, tapHold: null };

const v = (x: number, y: number): Vec2 => ({ x, y });

function lowestHolds(holds: readonly Hold[]): [Hold, Hold] {
  const sorted = [...holds].sort((a, b) => a.y - b.y);
  return [sorted[0], sorted[1] ?? sorted[0]];
}

/** 떨어지는 몸: 모드가 끝난 뒤 바닥까지 떨어지는 연출만 한다. */
function fallStep(pose: Pose, vel: Vec2, dt: number): void {
  vel.y -= GRAVITY * dt;
  for (const p of [pose.body, pose.handL, pose.handR]) {
    p.x += vel.x * dt;
    p.y += vel.y * dt;
  }
  const floor = 0.9;
  if (pose.body.y < floor) {
    const lift = floor - pose.body.y;
    for (const p of [pose.body, pose.handL, pose.handR]) p.y += lift;
    vel.x = 0;
    vel.y = 0;
  }
}

// ───────────────────────── 홀드 잡기 ─────────────────────────

export class ReachMode implements ClimbMode {
  readonly id = 'reach';
  status: Status = 'climbing';
  failReason: FailReason = null;
  stamina: number = REACH.staminaMax;
  hands: [Hold, Hold];
  private startY: number;
  private best = 0;
  private anim: { hand: 0 | 1; from: Vec2; t: number } | null = null;
  private fallVel = v(0, 0);
  readonly pose: Pose;

  constructor(holds: () => readonly Hold[]) {
    this.hands = lowestHolds(holds());
    this.startY = Math.min(this.hands[0].y, this.hands[1].y);
    this.pose = { body: v(0, 0), handL: v(0, 0), handR: v(0, 0), airborne: false };
    this.syncPose();
  }

  get height(): number {
    return this.best;
  }

  get meter(): number {
    return this.stamina / REACH.staminaMax;
  }

  /** 이 홀드를 어느 손으로 잡을 수 있는지. 'no'면 너무 멀다. */
  plan(target: Hold): { hand: 0 | 1; dyno: boolean } | null {
    if (target.id === this.hands[0].id || target.id === this.hands[1].id) return null;
    const options = ([0, 1] as const)
      .map((hand) => {
        const stay = this.hands[hand === 0 ? 1 : 0];
        const dist = Math.hypot(target.x - stay.x, target.y - stay.y);
        return { hand, dist, lower: this.hands[hand].y };
      })
      .filter((o) => o.dist <= REACH.dynoReach)
      // 닿는 쪽 먼저, 그다음 낮은 손을 옮긴다(사람이 오르는 순서).
      .sort((a, b) => Number(a.dist > REACH.reach) - Number(b.dist > REACH.reach) || a.lower - b.lower);
    const pick = options[0];
    if (!pick) return null;
    return { hand: pick.hand, dyno: pick.dist > REACH.reach };
  }

  update(dt: number, input: ModeInput): ModeEvent[] {
    const events: ModeEvent[] = [];
    if (this.status === 'fallen') {
      fallStep(this.pose, this.fallVel, dt);
      return events;
    }
    if (this.status === 'topped') return events;

    if (input.tapHold && !this.anim) {
      const plan = this.plan(input.tapHold);
      if (!plan) {
        if (input.tapHold.id !== this.hands[0].id && input.tapHold.id !== this.hands[1].id) events.push('tooFar');
      } else {
        const from = plan.hand === 0 ? { ...this.pose.handL } : { ...this.pose.handR };
        this.hands[plan.hand] = input.tapHold;
        this.stamina -= plan.dyno ? REACH.dynoCost : REACH.moveCost;
        this.anim = { hand: plan.hand, from, t: 0 };
        events.push(plan.dyno ? 'dyno' : 'grab');
        const top = Math.max(this.hands[0].y, this.hands[1].y);
        this.best = Math.max(this.best, top - this.startY);
        if (input.tapHold.kind === 'top') {
          this.status = 'topped';
          events.push('top');
        }
      }
    }

    const crimps = this.hands.filter((h) => h.kind === 'crimp').length;
    const resting = this.hands.every((h) => h.kind !== 'crimp') && this.hands[0].id !== this.hands[1].id
      && Math.abs(this.hands[0].y - this.hands[1].y) <= REACH.restSpread;
    if (resting) this.stamina = Math.min(REACH.staminaMax, this.stamina + REACH.restRegen * dt);
    else this.stamina -= (REACH.drainBase + REACH.drainCrimp * crimps) * dt;

    if (this.stamina <= 0 && this.status === 'climbing') {
      this.stamina = 0;
      this.status = 'fallen';
      this.failReason = 'stamina';
      events.push('fall');
    }

    if (this.anim) {
      this.anim.t += dt / REACH.handMoveTime;
      if (this.anim.t >= 1) this.anim = null;
    }
    this.syncPose();
    return events;
  }

  private syncPose(): void {
    const [l, r] = this.hands;
    const hl = v(l.x, l.y);
    const hr = v(r.x, r.y);
    if (this.anim) {
      const k = easeOut(Math.min(1, this.anim.t));
      const target = this.anim.hand === 0 ? hl : hr;
      target.x = this.anim.from.x + (target.x - this.anim.from.x) * k;
      target.y = this.anim.from.y + (target.y - this.anim.from.y) * k + Math.sin(k * Math.PI) * 0.15;
    }
    // 손이 같은 홀드면 살짝 벌려 보이게
    if (l.id === r.id) {
      hl.x -= 0.09;
      hr.x += 0.09;
    }
    this.pose.handL = hl;
    this.pose.handR = hr;
    const spread = Math.hypot(hl.x - hr.x, hl.y - hr.y);
    this.pose.body = v((hl.x + hr.x) / 2, Math.min(hl.y, hr.y) - 0.85 + Math.min(0.3, spread * 0.15));
  }
}

function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

// ───────────────────────── 흔들기 ─────────────────────────

export class SwingMode implements ClimbMode {
  readonly id = 'swing';
  status: Status = 'climbing';
  failReason: FailReason = null;
  hold: Hold | null;
  angle = 0.15;
  angVel = 0;
  grip: number = SWING.gripTime;
  pos = v(0, 0);
  vel = v(0, 0);
  /** 방금 놓은 홀드(바로 다시 잡지 않게). 시험 봇이 복사할 수 있게 공개. */
  ignore: { id: number; t: number } | null = null;
  private startY: number;
  private best = 0;
  private highestHoldY: number;
  readonly pose: Pose;

  private readonly holds: () => readonly Hold[];

  constructor(holds: () => readonly Hold[]) {
    this.holds = holds;
    const [start] = lowestHolds(holds());
    this.hold = start;
    this.startY = start.y;
    this.highestHoldY = start.y;
    this.pose = { body: v(0, 0), handL: v(0, 0), handR: v(0, 0), airborne: false };
    this.syncPose();
  }

  get height(): number {
    return this.best;
  }

  get meter(): number {
    return this.hold ? this.grip / this.gripFor(this.hold) : 0;
  }

  /** 높을수록, 작은 홀드일수록 오래 못 매달린다. */
  gripFor(h: Hold): number {
    const base = SWING.gripTime + (SWING.gripTimeHard - SWING.gripTime) * difficultyAt(h.y);
    return h.kind === 'crimp' ? base * SWING.crimpGrip : base;
  }

  update(dt: number, input: ModeInput): ModeEvent[] {
    const events: ModeEvent[] = [];
    if (this.status === 'topped') return events;
    if (this.ignore) {
      this.ignore.t -= dt;
      if (this.ignore.t <= 0) this.ignore = null;
    }

    if (this.hold && this.status === 'climbing') {
      const L = SWING.ropeLength;
      const pump = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const acc = -(GRAVITY / L) * Math.sin(this.angle) + pump * SWING.pumpAccel - SWING.damping * this.angVel;
      this.angVel += acc * dt;
      this.angle += this.angVel * dt;
      if (Math.abs(this.angle) > SWING.maxAngle) {
        this.angle = Math.sign(this.angle) * SWING.maxAngle;
        this.angVel *= -0.3;
      }
      this.grip -= dt;
      const slip = this.grip <= 0;
      if (input.release || slip) {
        const t = v(Math.cos(this.angle), Math.sin(this.angle));
        const speed = L * this.angVel * (slip ? 1 : SWING.releaseBoost);
        this.pos = this.bodyOnRope();
        this.vel = v(t.x * speed, t.y * speed + (slip ? 0 : SWING.kickUp));
        this.ignore = { id: this.hold.id, t: SWING.regrabDelay };
        this.hold = null;
        if (slip) this.failReason = 'grip';
        events.push(slip ? 'slip' : 'release');
      }
    } else if (!this.hold) {
      this.vel.y -= GRAVITY * dt;
      this.pos.x += this.vel.x * dt;
      this.pos.y += this.vel.y * dt;
      const limit = WALL.halfWidth - 0.3;
      if (Math.abs(this.pos.x) > limit) {
        this.pos.x = Math.sign(this.pos.x) * limit;
        this.vel.x *= -0.4;
      }
      if (this.status === 'climbing') {
        const hand = this.reachingHand();
        const near = nearestHold(
          this.holds().filter((h) => h.id !== this.ignore?.id),
          hand.x,
          hand.y,
          SWING.catchRadius,
        );
        if (near) {
          this.catch(near);
          events.push('grab');
          if (near.kind === 'top') {
            this.status = 'topped';
            events.push('top');
          }
        } else if (this.pos.y < Math.max(0.9, this.highestHoldY - 6) || this.pos.y < 0.9) {
          this.status = 'fallen';
          if (!this.failReason) this.failReason = 'missed';
          events.push('fall');
        }
      } else if (this.pos.y < 0.9) {
        this.pos.y = 0.9;
        this.vel = v(0, 0);
      }
    }
    this.syncPose();
    return events;
  }

  private catch(h: Hold): void {
    const rx = this.pos.x - h.x;
    const ry = this.pos.y - h.y;
    this.angle = Math.max(-SWING.maxAngle, Math.min(SWING.maxAngle, Math.atan2(rx, -ry)));
    const t = v(Math.cos(this.angle), Math.sin(this.angle));
    this.angVel = ((this.vel.x * t.x + this.vel.y * t.y) / SWING.ropeLength) * 0.6;
    this.hold = h;
    this.grip = this.gripFor(h);
    this.failReason = null;
    this.highestHoldY = Math.max(this.highestHoldY, h.y);
    this.best = Math.max(this.best, h.y - this.startY);
  }

  private bodyOnRope(): Vec2 {
    const h = this.hold!;
    return v(h.x + SWING.ropeLength * Math.sin(this.angle), h.y - SWING.ropeLength * Math.cos(this.angle));
  }

  /** 날 때 위로 뻗은 손 위치. */
  reachingHand(): Vec2 {
    return v(this.pos.x + this.vel.x * 0.04, this.pos.y + 0.9);
  }

  private syncPose(): void {
    if (this.hold) {
      const body = this.bodyOnRope();
      this.pose.body = body;
      this.pose.handL = v(this.hold.x - 0.05, this.hold.y);
      // 빈 손은 몸 옆에서 흔들림 방향으로
      this.pose.handR = v(body.x + 0.45 * Math.cos(this.angle) + 0.1, body.y - 0.2 + 0.35 * Math.sin(this.angle));
      this.pose.airborne = false;
    } else {
      const hand = this.reachingHand();
      this.pose.body = { ...this.pos };
      this.pose.handL = v(hand.x - 0.12, hand.y);
      this.pose.handR = v(hand.x + 0.12, hand.y - 0.05);
      this.pose.airborne = true;
    }
  }
}

// ───────────────────────── 점프 ─────────────────────────

export class JumpMode implements ClimbMode {
  readonly id = 'jump';
  status: Status = 'climbing';
  failReason: FailReason = null;
  feet = v(0, 0);
  vel = v(0, JUMP.bounceSpeed);
  private bestLanded = 0;
  private startY = 0;
  /** 부서진 작은 홀드 id. 그리기에서 숨긴다. */
  readonly broken = new Set<number>();
  readonly meter = null;
  readonly pose: Pose;

  private readonly holds: () => readonly Hold[];

  constructor(holds: () => readonly Hold[]) {
    this.holds = holds;
    this.pose = { body: v(0, 0), handL: v(0, 0), handR: v(0, 0), airborne: true };
    this.syncPose();
  }

  get height(): number {
    return this.bestLanded - this.startY;
  }

  update(dt: number, input: ModeInput): ModeEvent[] {
    const events: ModeEvent[] = [];
    if (this.status === 'topped') return events;
    const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const targetVx = dir * JUMP.moveSpeed;
    const dv = targetVx - this.vel.x;
    this.vel.x += Math.sign(dv) * Math.min(Math.abs(dv), JUMP.moveAccel * dt);
    this.vel.y -= GRAVITY * dt;
    const prevY = this.feet.y;
    this.feet.x += this.vel.x * dt;
    this.feet.y += this.vel.y * dt;
    const limit = WALL.halfWidth - 0.3;
    if (Math.abs(this.feet.x) > limit) {
      this.feet.x = Math.sign(this.feet.x) * limit;
      this.vel.x = 0;
    }

    if (this.status === 'climbing' && this.vel.y < 0) {
      // 바닥은 아직 높이 오르기 전까지만 받쳐 준다.
      if (this.feet.y <= 0 && this.bestLanded < JUMP.fallMargin) {
        this.feet.y = 0;
        this.vel.y = JUMP.bounceSpeed;
        events.push('land');
      } else {
        for (const h of this.holds()) {
          if (this.broken.has(h.id)) continue;
          if (prevY >= h.y && this.feet.y < h.y && Math.abs(this.feet.x - h.x) <= JUMP.ledgeHalfWidth) {
            this.feet.y = h.y;
            this.vel.y = JUMP.bounceSpeed;
            this.bestLanded = Math.max(this.bestLanded, h.y);
            events.push('land');
            if (h.kind === 'crimp' && JUMP.crimpBreaks) {
              this.broken.add(h.id);
              events.push('crumble');
            }
            if (h.kind === 'top') {
              this.status = 'topped';
              events.push('top');
            }
            break;
          }
        }
      }
      if (this.status === 'climbing' && this.feet.y < this.bestLanded - JUMP.fallMargin) {
        this.status = 'fallen';
        this.failReason = 'missed';
        events.push('fall');
      }
    }
    if (this.status === 'fallen' && this.feet.y < 0) {
      this.feet.y = 0;
      this.vel = v(0, 0);
    }
    this.syncPose();
    return events;
  }

  private syncPose(): void {
    const up = this.vel.y > 0;
    this.pose.body = v(this.feet.x, this.feet.y + 0.75);
    const lift = up ? 0.75 : 0.35;
    this.pose.handL = v(this.feet.x - 0.35, this.feet.y + 0.75 + lift);
    this.pose.handR = v(this.feet.x + 0.35, this.feet.y + 0.75 + lift);
    this.pose.airborne = true;
  }
}

export function createMode(id: ModeId, holds: () => readonly Hold[]): ClimbMode {
  if (id === 'reach') return new ReachMode(holds);
  if (id === 'swing') return new SwingMode(holds);
  return new JumpMode(holds);
}
