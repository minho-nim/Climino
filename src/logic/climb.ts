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
/** 힘이 바뀌는 까닭: 쉬는 중·손 털기(참) / 한 손·발 없음·작은 홀드·팔 굽힘·매달림(줄어듦) */
export type StaminaWhy = 'rest' | 'shake' | 'oneHand' | 'noFeet' | 'crimp' | 'bent' | 'hang';

export type FailReason = 'stamina' | 'slip' | 'missed' | 'letGo' | null;

export interface Vec2 {
  x: number;
  y: number;
}

/** 발 쓰는 법: 발끝으로 디딤 · 뒤꿈치 걸기(힐훅) · 홀드 없이 벽 밀기(스미어) · 옆으로 뻗어 균형(플래깅) · 늘어뜨림 */
export type FootMode = 'toe' | 'heel' | 'smear' | 'flag' | 'dangle';

/** 그리기에 필요한 자세. */
export interface Pose {
  body: Vec2;
  handL: Vec2;
  handR: Vec2;
  /** 발 위치(디딘 곳). null이면 홀드에 없음(footMode가 스미어·플래깅·늘어뜨림). */
  feet: [Vec2 | null, Vec2 | null];
  footMode: [FootMode, FootMode];
  /** 벽을 미는 발(스미어)이 디딘 벽 위 자리. 몸이 움직여도 그 자리에 붙어 있다가 다리가 다 펴지면 옮겨 딛는다 */
  smear: [Vec2 | null, Vec2 | null];
  /** 손을 털며 쉬는 중 */
  shake: [boolean, boolean];
  /** 팔이 터질 듯함(0~1): 떨림 */
  pump: number;
  /** 몸을 던져 날거나 떨어지는 중 */
  airborne: boolean;
}

/** 팔다리 번호: 0 왼손 · 1 오른손 · 2 왼발 · 3 오른발 */
export type Limb = 0 | 1 | 2 | 3;

/** 입력: 홀드를 누름(알맞은 손·발이 감) · 손으로만 · 팔다리를 끌어다 놓음 · 몸통 끌기 · 당겼다 놓아 뛰기 */
export type Cmd =
  | { kind: 'hand'; hold: Hold }
  | { kind: 'foot'; hold: Hold }
  | { kind: 'limb'; limb: Limb; hold: Hold | null }
  | { kind: 'body'; at: Vec2 | null }
  | { kind: 'sling'; pull: Vec2 }
  /** 빈손을 이 자리로 뻗는다(손가락을 따라감). 홀드에 닿으면 잡는다. null이면 그만 뻗고 늘어뜨린다(다른 손이 잡고 있으면 턴다). */
  | { kind: 'reach'; hand: 0 | 1; at: Vec2 | null }
  /** 잡은 손을 놓는다. 두 손 다 놓으면 떨어지고, 몸을 끌어올리던 중이면 튀어 오른다. */
  | { kind: 'let'; hand: 0 | 1 };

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
  | 'top'
  | 'step'
  | 'heel'
  | 'deadpoint'
  | 'whiff'
  | 'shake'
  | 'pop';

export type Plan = { hand: 0 | 1; dyno: boolean } | { deny: 'tooFar' | 'offRoute' | 'footOnly' } | null;

const v = (x: number, y: number): Vec2 => ({ x, y });
const isHold = (x: Hold | Cmd): x is Hold => 'id' in x;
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
  /** 힘이 지금 왜 줄거나 차는지(화면에 보여 줌) */
  staminaWhy: StaminaWhy = 'hang';
  /** 힘이 초당 얼마나 바뀌는지(+ 차고, - 줄고) */
  staminaRate = 0;
  moving: { hand: 0 | 1; target: Hold; from: Vec2; fromHold: Hold | null; t: number; dur: number } | null = null;
  flight: { t: number; tApex: number; target: Hold | null; launchY: number } | null = null;
  footMoving: { foot: 0 | 1; target: Hold; from: Vec2; t: number; dur: number; auto?: boolean } | null = null;
  /** 몸통을 끌어 둔 자리(무게중심). 손을 옮기기 시작하면 풀린다. */
  bodyTarget: Vec2 | null = null;
  /** 손을 털며 쉬는 중(일부러 뗀 손) */
  shake: [boolean, boolean] = [false, false];
  /** 발이 지금 어떻게 디뎠는지 */
  footMode: [FootMode, FootMode] = ['dangle', 'dangle'];
  /** 손마다 팔 굽힘 배율(1 = 편 팔) */
  bend: [number, number] = [1, 1];
  /** 손가락이 끄는 빈손의 자리와 목표 */
  freeHand: [Vec2 | null, Vec2 | null] = [null, null];
  aim: [Vec2 | null, Vec2 | null] = [null, null];
  /** 방금 뗀 홀드(손이 멀어질 때까지 다시 잡지 않음) */
  private leftHold: [number | null, number | null] = [null, null];
  /** 놓은 홀드를 다시 잡을 수 있기까지 남은 시간(놓자마자 되잡지 않게 잠깐만) */
  private leftT: [number, number] = [0, 0];
  /** 손을 뻗느라 몸을 끌고 있음(손이 잡거나 그만 뻗으면 푼다) */
  private reachBody = false;
  /** 빠진 발이 반사적으로 가까운 홀드를 다시 디딜 때까지 남은 시간(초) */
  private recoverT: [number, number] = [0, 0];
  /** 일부러 뗀 발(반사로 다시 딛지 않음) */
  private footOff: [boolean, boolean] = [false, false];
  /** 가만히 있을 때 무릎을 굽혀 엉덩이를 내리는 정도(m): 팔을 펴고 뼈로 매달리게 된다 */
  relax = 0;
  /** 발을 저절로 옮김(봇·시험용). 사람은 직접 놓는다. */
  readonly autoFeet: boolean;
  readonly pose: Pose;

  private readonly holds: () => readonly Hold[];
  private pending: Hold | Cmd | null = null;
  private footTimer = 0;
  private slipT: [number, number] = [0, 0];
  private readonly startY: number;
  private best = 0;
  private warnedMatch = false;
  private readonly footPos: [Vec2 | null, Vec2 | null] = [null, null];
  /** 스미어 발이 디딘 벽 자리(물리)와 그려지는 자리(옮겨 디딜 때 부드럽게) */
  private readonly smearAt: [Vec2 | null, Vec2 | null] = [null, null];
  private readonly smearPos: [Vec2 | null, Vec2 | null] = [null, null];

  constructor(holds: () => readonly Hold[], opts: { autoFeet?: boolean } = {}) {
    this.holds = holds;
    this.autoFeet = opts.autoFeet ?? false;
    const start = [...holds()].filter(canHand).sort((a, b) => a.y - b.y).slice(0, 2);
    const a = start[0];
    const b = start[1] ?? start[0];
    this.hands = a.x <= b.x ? [a, b] : [b, a];
    this.startY = Math.min(a.y, b.y);
    this.p = v((a.x + b.x) / 2, Math.min(a.y, b.y) - PHYS.shoulderY - PHYS.armLen * 0.95);
    this.pose = {
      body: v(0, 0),
      handL: v(0, 0),
      handR: v(0, 0),
      feet: [null, null],
      footMode: ['dangle', 'dangle'],
      smear: [null, null],
      shake: [false, false],
      pump: 0,
      airborne: false,
    };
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

  /** 엉덩이(발 i 쪽) 자리 */
  hip(i: 0 | 1): Vec2 {
    return v(this.p.x + SIDE[i] * 0.1, this.p.y - PHYS.hipY);
  }

  /** 이 홀드에 발을 올리면 어느 발이 가는지(못 가면 null). */
  footPlan(target: Hold): 0 | 1 | null {
    if (!canFoot(target) || this.status !== 'climbing' || this.flight) return null;
    const ok: (0 | 1)[] = [];
    for (const i of [0, 1] as const) {
      const hip = this.hip(i);
      const d = Math.hypot(target.x - hip.x, target.y - hip.y);
      if (d <= PHYS.footReach && target.y <= hip.y + PHYS.footHigh && this.feet[i]?.id !== target.id) ok.push(i);
    }
    if (ok.length === 0) return null;
    if (ok.length === 1) return ok[0];
    // 홀드 쪽 발, 같으면 빈 발·낮은 발
    const side: 0 | 1 = target.x < this.p.x ? 0 : 1;
    const other: 0 | 1 = side === 0 ? 1 : 0;
    if (Math.abs(target.x - this.p.x) > 0.12) return side;
    const fy = (i: 0 | 1) => this.feet[i]?.y ?? -Infinity;
    return fy(side) <= fy(other) ? side : other;
  }

  /** 누른 홀드에 손이 갈지 발이 갈지: 허리 아래는 발, 발 홀드는 발, 나머지는 손. */
  limbFor(target: Hold): 'hand' | 'foot' {
    if (!canHand(target)) return 'foot';
    if (target.y < this.p.y - 0.12 && this.footPlan(target) !== null) return 'foot';
    return 'hand';
  }

  /** 이 홀드를 누르면 어떻게 되는지: 어느 손이 가는지, 뛰어 잡기인지, 못 가는지. */
  /** 손 hand가 다른 손을 잡은 채 target에 (뛰지 않고) 닿는지. 조준 보정에 쓴다 */
  handReaches(hand: 0 | 1, target: Hold): boolean {
    if (!canHand(target) || target.off) return false;
    const stay = this.hands[hand === 0 ? 1 : 0];
    if (!stay || stay.id === target.id) return true;
    return reachDistance(stay, target, hand) <= PHYS.staticReach;
  }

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

  /** dt는 1/120초 이하로 나눠 부른다. input: 이번에 누른 홀드(알맞은 손·발이 감) 또는 명령. */
  update(dt: number, input: Hold | Cmd | null): ClimbEvent[] {
    const events: ClimbEvent[] = [];
    if (this.status === 'fallen') {
      this.fallStep(dt);
      this.syncPose(dt);
      return events;
    }
    if (input) {
      // 몸통 끌기는 기다리지 않고 바로
      if (!isHold(input) && input.kind === 'body') this.setBody(input.at);
      else if (!isHold(input) && input.kind === 'reach') this.setAim(input.hand, input.at);
      else if (!isHold(input) && input.kind === 'let') this.letGo(input.hand, events);
      else if (this.flight) this.tryCatch(input, events);
      else this.pending = input;
    }
    if (this.status === 'climbing' && this.pending && !this.flight) {
      const cmd = this.pending;
      const isFoot = !isHold(cmd) && (cmd.kind === 'foot' || (cmd.kind === 'limb' && cmd.limb >= 2));
      // 손은 손을 옮기는 중이 아니면, 발은 발을 옮기는 중이 아니면 바로
      if (isFoot ? !this.footMoving : !this.moving) {
        this.pending = null;
        this.dispatch(cmd, events);
      }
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
        this.shake[m.hand] = false;
        this.slipT[m.hand] = 0;
        events.push(other?.id === m.target.id ? 'match' : 'grab');
        this.afterGrab(events);
        this.footTimer = 0.08; // 손이 올라가면 곧 발도 옮긴다
      }
    }

    if (this.footMoving) {
      const f = this.footMoving;
      f.t += dt;
      if (f.t >= f.dur) {
        this.footMoving = null;
        const hip = this.hip(f.foot);
        if (Math.hypot(f.target.x - hip.x, f.target.y - hip.y) <= PHYS.footReach + 0.08 && f.target.y <= hip.y + PHYS.footHigh + 0.05) {
          this.feet[f.foot] = f.target;
          events.push(f.target.y >= hip.y - PHYS.heelY ? 'heel' : 'step');
        } else if (!f.auto) events.push('tooFar');
      }
    }

    if (this.status === 'climbing') this.freeHandStep(dt, events);
    if (this.flight) this.flightStep(dt, events);

    if (this.status === 'climbing' && !this.flight) {
      // 빠진 발은 잠깐 뒤 닿는 홀드를 저절로 다시 디딘다(반사). 일부러 뗀 발은 그대로. 어디에 디딜지는 직접 끌어 바꾼다
      for (const i of [0, 1] as const) {
        if (this.autoFeet || this.feet[i] || this.footOff[i] || this.footMoving) {
          this.recoverT[i] = PHYS.footRecover;
          continue;
        }
        this.recoverT[i] -= dt;
        if (this.recoverT[i] > 0) continue;
        this.recoverT[i] = PHYS.footRecover;
        const hip = this.hip(i);
        let best: Hold | null = null;
        for (const h of this.holds()) {
          if (h.off || this.feet[i === 0 ? 1 : 0]?.id === h.id) continue;
          if (Math.hypot(h.x - hip.x, h.y - hip.y) > PHYS.footReach || h.y > hip.y - PHYS.heelY - 0.05) continue;
          if (!best || h.y > best.y) best = h;
        }
        if (best) {
          this.step(best, i, events);
          const fm = this.footMoving as Climb['footMoving'];
          if (fm) fm.auto = true;
        }
      }
      if (this.autoFeet) {
        this.footTimer -= dt;
        // 손가락으로 손을 뻗는 중(사람 조작)에는 발을 몸 아래 좋은 자리로 옮기고, 다리가 다 펴져
        // 곧 빠질 것 같으면 기다리지 않고 바로 따라 올린다(발이 빠진 채 한 손으로 매달리면 힘이 크게 빠진다)
        const reaching = this.aim[0] !== null || this.aim[1] !== null;
        const strained = reaching && this.feetStrained();
        // 빈 발(벽을 미는 발)은 디딜 홀드가 닿으면 곧 옮겨 딛는다(정해진 간격보다 자주, 조금 흔들려도)
        const free = !this.feet[0] || !this.feet[1];
        if (this.footTimer <= 0 || strained) {
          if (this.footTimer <= 0) this.footTimer = free ? PHYS.footEveryFree : PHYS.footEvery;
          // 크게 흔들리는 동안에는 발을 못 붙인다(몸을 끌어올리거나 손을 뻗는 중에는 발을 따라 올린다)
          if (this.speed < (free ? PHYS.footFreeSpeed : 1.2) || this.moving || reaching) this.pickFeet(reaching);
        }
      }
      this.gripStep(dt, events);
    }
    this.syncPose(dt);
    return events;
  }

  // ───────── 행동 ─────────

  private dispatch(cmd: Hold | Cmd, events: ClimbEvent[]): void {
    if (isHold(cmd)) {
      if (this.limbFor(cmd) === 'foot') this.step(cmd, null, events);
      else this.act(cmd, events);
      return;
    }
    switch (cmd.kind) {
      case 'hand':
        this.act(cmd.hold, events);
        break;
      case 'foot':
        this.step(cmd.hold, null, events);
        break;
      case 'limb':
        if (cmd.limb >= 2) {
          const foot = (cmd.limb - 2) as 0 | 1;
          if (cmd.hold) this.step(cmd.hold, foot, events);
          else {
            this.feet[foot] = null; // 발을 떼서 옆으로 뻗거나 벽을 민다
            this.footOff[foot] = true;
          }
        } else {
          const hand = cmd.limb as 0 | 1;
          if (cmd.hold) this.act(cmd.hold, events, hand);
          else if (this.hands[hand === 0 ? 1 : 0] && this.hands[hand]) {
            // 한 손을 떼고 턴다(다른 손으로 버티며 쉬기)
            this.hands[hand] = null;
            this.shake[hand] = true;
            events.push('shake');
          }
        }
        break;
      case 'sling':
        this.sling(cmd.pull, events);
        break;
      default:
        break;
    }
  }

  /** 빈손 i를 at으로 뻗는다(잡은 손이면 먼저 놓는다). */
  private setAim(i: 0 | 1, at: Vec2 | null): void {
    if (this.status !== 'climbing' || this.moving?.hand === i) return;
    if (at && this.hands[i]) {
      const other = this.hands[i === 0 ? 1 : 0];
      if (!other && !this.flight) return; // 한 손뿐이면 그 손은 못 뗀다
      this.freeHand[i] = v(this.hands[i]!.x, this.hands[i]!.y);
      this.leftHold[i] = this.hands[i]!.id;
      this.leftT[i] = PHYS.regrabDelay;
      this.hands[i] = null;
      this.slipT[i] = 0;
    }
    this.aim[i] = at ? v(at.x, at.y) : null;
    if (!at && this.reachBody) {
      this.bodyTarget = null;
      this.reachBody = false;
    }
    // 그만 뻗은 빈손은 늘어뜨려 턴다(다른 손이 잡고 있으면 쉬기)
    this.shake[i] = !at && !this.hands[i] && !this.flight && this.hands[i === 0 ? 1 : 0] !== null;
  }

  /** 잡은 손 i를 놓는다. */
  private letGo(i: 0 | 1, events: ClimbEvent[]): void {
    const h = this.hands[i];
    if (!h || this.status !== 'climbing') return;
    this.hands[i] = null;
    this.freeHand[i] = v(h.x, h.y);
    this.leftHold[i] = h.id;
    this.leftT[i] = PHYS.regrabDelay;
    this.aim[i] = null;
    this.slipT[i] = 0;
    if (this.hands[0] || this.hands[1]) {
      this.shake[i] = true;
      events.push('shake');
      return;
    }
    // 두 손을 다 놓음: 몸을 끌어올리던 중이면 튀어 오르고(데드포인트로 잡을 기회), 아니면 떨어진다
    const up = this.bodyTarget ? this.bodyTarget.y - this.p.y : 0;
    if (this.vel.y > 0.4 && up > 0.05) {
      const power = 0.6 + 0.4 * Math.max(0, this.stamina) / PHYS.staminaMax;
      const max = Math.sqrt(2 * GRAVITY * PHYS.dynoRise * power);
      const vy = Math.min(max, this.vel.y * 1.6 + up * 2.2);
      this.vel.y = vy;
      this.vel.x *= 1.3;
      this.stamina -= PHYS.dynoCost * 0.6;
      this.feet = [null, null];
      this.footMoving = null;
      this.bodyTarget = null;
      this.shake = [false, false];
      this.flight = { t: 0, tApex: Math.max(0.05, vy / GRAVITY), target: null, launchY: this.p.y };
      events.push('pop');
    } else {
      this.fall('letGo', events);
    }
  }

  /** 손가락이 끄는 빈손: 따라가다가 홀드에 닿으면 잡는다(날 때는 꼭짓점 근처면 데드포인트). */
  private freeHandStep(dt: number, events: ClimbEvent[]): void {
    for (const i of [0, 1] as const) {
      if (this.hands[i] || this.moving?.hand === i) {
        this.freeHand[i] = null;
        continue;
      }
      const goal = this.aim[i];
      if (!goal) {
        this.freeHand[i] = null;
        continue;
      }
      const sx = this.p.x + SIDE[i] * 0.15;
      const sy = this.p.y + PHYS.shoulderY;
      const reach = PHYS.armLen + PHYS.stretch;
      let gx = goal.x;
      let gy = goal.y;
      const gl = Math.hypot(gx - sx, gy - sy);
      if (gl > reach) {
        gx = sx + ((gx - sx) / gl) * reach;
        gy = sy + ((gy - sy) / gl) * reach;
      }
      const cur = this.freeHand[i] ?? v(i === 0 ? this.pose.handL.x : this.pose.handR.x, i === 0 ? this.pose.handL.y : this.pose.handR.y);
      const dx = gx - cur.x;
      const dy = gy - cur.y;
      const d = Math.hypot(dx, dy);
      const step = PHYS.handSpeed * dt;
      const next = d <= step ? v(gx, gy) : v(cur.x + (dx / d) * step, cur.y + (dy / d) * step);
      // 팔이 닿는 데까지만(몸이 움직여도)
      const nl = Math.hypot(next.x - sx, next.y - sy);
      if (nl > reach) {
        next.x = sx + ((next.x - sx) / nl) * reach;
        next.y = sy + ((next.y - sy) / nl) * reach;
      }
      this.freeHand[i] = next;
      // 팔이 모자라면 남은 손·발로 몸을 그쪽으로 끌어 올린다(뻗는 손 쪽으로 무게를 싣기)
      const other = this.hands[i === 0 ? 1 : 0];
      if (!this.flight && other && gl > reach * 0.85) {
        // 어깨가 홀드에서 팔 길이만큼 떨어진 곳까지만(필요한 만큼만 몸을 옮겨 발이 덜 빠지게)
        const keep = reach * 0.9;
        this.setBody(v(goal.x - SIDE[i] * 0.15 - ((goal.x - sx) / gl) * keep, goal.y - PHYS.shoulderY - ((goal.y - sy) / gl) * keep));
        this.reachBody = true;
      }
      let best: Hold | null = null;
      let bestD: number = PHYS.grabRadius;
      for (const h of this.holds()) {
        if (!canHand(h) || h.off) continue;
        const hd = Math.hypot(h.x - next.x, h.y - next.y);
        if (h.id === this.leftHold[i]) {
          // 잠깐 지나거나 손이 홀드에서 벗어나면 다시 잡을 수 있다
          this.leftT[i] -= dt;
          if (this.leftT[i] <= 0 || hd > PHYS.grabRadius) this.leftHold[i] = null;
          else continue;
        }
        // 손가락이 가리키는 홀드만(지나가며 다른 홀드를 잡지 않게)
        if (hd < bestD && Math.hypot(h.x - goal.x, h.y - goal.y) < PHYS.grabRadius + 0.12 && Math.hypot(h.x - sx, h.y - sy) <= reach - 0.01) {
          bestD = hd;
          best = h;
        }
      }
      if (!best) continue;
      if (this.flight) {
        if (this.speed > PHYS.catchSpeed * 1.15) continue;
        const off = Math.abs(this.flight.t - this.flight.tApex);
        this.flight = null;
        const deadpoint = off <= PHYS.deadpoint;
        this.vel.x *= deadpoint ? 0.25 : 0.6;
        this.vel.y *= deadpoint ? 0.25 : 0.6;
        if (deadpoint) {
          this.stamina = Math.min(PHYS.staminaMax, this.stamina + PHYS.deadpointBonus);
          events.push('deadpoint');
        }
        events.push('catch');
      } else {
        events.push(this.hands[i === 0 ? 1 : 0]?.id === best.id ? 'match' : 'grab');
      }
      this.hands[i] = best;
      this.freeHand[i] = null;
      this.aim[i] = null;
      if (this.reachBody) {
        // 잡는 순간 버텨서 몸이 크게 흔들리지 않게
        this.bodyTarget = null;
        this.reachBody = false;
        this.vel.x *= 0.5;
        this.vel.y *= 0.5;
      }
      this.shake[i] = false;
      this.slipT[i] = 0;
      this.afterGrab(events);
    }
  }

  /** 발 옮기기. foot을 안 주면 알맞은 발. */
  private step(target: Hold, foot: 0 | 1 | null, events: ClimbEvent[]): void {
    if (target.off) {
      events.push('offRoute');
      return;
    }
    let i = foot ?? this.footPlan(target);
    if (i !== null && foot !== null) {
      const hip = this.hip(i);
      if (Math.hypot(target.x - hip.x, target.y - hip.y) > PHYS.footReach || target.y > hip.y + PHYS.footHigh) i = null;
    }
    if (i === null) {
      events.push('tooFar');
      return;
    }
    const prev = this.feet[i];
    const from = prev ? v(prev.x, prev.y) : v(this.hip(i).x + SIDE[i] * 0.15, this.hip(i).y - 0.6);
    this.feet[i] = null;
    this.footOff[i] = false;
    this.footMoving = { foot: i, target, from, t: 0, dur: PHYS.footMoveBase + PHYS.footMovePerM * Math.hypot(target.x - from.x, target.y - from.y) };
  }

  /** 몸통을 끌어 무게중심을 옮긴다(팔이 닿는 데까지). null이면 놓는다. */
  private setBody(at: Vec2 | null): void {
    if (!at) {
      this.bodyTarget = null;
      return;
    }
    let x = at.x;
    let y = at.y;
    const dx = x - this.p.x;
    const dy = y - this.p.y;
    const d = Math.hypot(dx, dy);
    if (d > 0.9) {
      x = this.p.x + (dx / d) * 0.9;
      y = this.p.y + (dy / d) * 0.9;
    }
    // 잡은 손에서 팔이 닿는 데까지만
    for (const i of [0, 1] as const) {
      const h = this.hands[i];
      if (!h) continue;
      const sx = x + SIDE[i] * 0.15 - h.x;
      const sy = y + PHYS.shoulderY - h.y;
      const l = Math.hypot(sx, sy);
      const max = PHYS.armLen + PHYS.stretch * 0.5;
      if (l > max) {
        x = h.x + (sx / l) * max - SIDE[i] * 0.15;
        y = h.y + (sy / l) * max - PHYS.shoulderY;
      }
    }
    this.bodyTarget = v(x, y);
  }

  /** 몸을 당겼다 놓아 뛴다: 당긴 반대쪽으로, 많이 당길수록 세게. 잡는 건 꼭짓점에서 홀드를 눌러서. */
  private sling(pull: Vec2, events: ClimbEvent[]): void {
    if (this.busy || (!this.hands[0] && !this.hands[1])) return;
    const len = Math.hypot(pull.x, pull.y);
    if (len < 0.12) return;
    const k = Math.min(1, len / PHYS.slingPull);
    const power = 0.6 + 0.4 * Math.max(0, this.stamina) / PHYS.staminaMax;
    const speed = Math.sqrt(2 * GRAVITY * PHYS.dynoRise * power) * (0.35 + 0.65 * k);
    const vx = Math.max(-PHYS.dynoMaxVx, Math.min(PHYS.dynoMaxVx, (-pull.x / len) * speed));
    const vy = (-pull.y / len) * speed;
    this.vel.x = vx;
    this.vel.y = vy;
    this.stamina -= PHYS.dynoCost * (0.4 + 0.6 * k);
    this.hands = [null, null];
    this.feet = [null, null];
    this.shake = [false, false];
    this.slipT = [0, 0];
    this.moving = null;
    this.footMoving = null;
    this.bodyTarget = null;
    this.flight = { t: 0, tApex: Math.max(0.05, vy / GRAVITY), target: null, launchY: this.p.y };
    events.push('dyno');
  }

  /** 날아가는 중 누름: 닿으면 가까운 손으로 잡는다. 꼭짓점 가까이일수록 덜 흔들린다. */
  private tryCatch(input: Hold | Cmd, events: ClimbEvent[]): void {
    const f = this.flight;
    if (!f) return;
    const target = isHold(input) ? input : input.kind === 'hand' || input.kind === 'foot' ? input.hold : input.kind === 'limb' ? input.hold : null;
    const cand = target && canHand(target) ? target : f.target;
    if (!cand) return;
    let best: 0 | 1 | null = null;
    let bestD = Infinity;
    for (const i of [0, 1] as const) {
      const d = Math.hypot(cand.x - (this.p.x + SIDE[i] * 0.15), cand.y - (this.p.y + PHYS.shoulderY));
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best === null || bestD > PHYS.armLen + PHYS.stretch || this.speed > PHYS.catchSpeed * 1.15) {
      events.push('whiff');
      return;
    }
    const off = Math.abs(f.t - f.tApex);
    this.flight = null;
    this.hands = [null, null];
    this.hands[best] = cand;
    if (off <= PHYS.deadpoint) {
      this.vel.x *= 0.25;
      this.vel.y *= 0.25;
      this.stamina = Math.min(PHYS.staminaMax, this.stamina + PHYS.deadpointBonus);
      events.push('deadpoint');
    } else {
      this.vel.x *= 0.6;
      this.vel.y *= 0.6;
    }
    events.push('catch');
    this.afterGrab(events);
  }

  private act(target: Hold, events: ClimbEvent[], force?: 0 | 1): void {
    if (force !== undefined) {
      const res = this.actWith(target, force);
      if (res) {
        events.push(res);
        return;
      }
      return;
    }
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
    this.startMove(plan.hand, target);
  }

  /** 정한 손으로 잡기(끌어다 놓기): 못 가면 이유 */
  private actWith(target: Hold, hand: 0 | 1): ClimbEvent | null {
    if (target.off) return 'offRoute';
    if (!canHand(target)) return 'footOnly';
    if (this.hands[hand]?.id === target.id) return null;
    const stay = this.hands[hand === 0 ? 1 : 0];
    const dist = stay ? reachDistance(stay, target, hand) : Math.hypot(target.x - this.p.x, target.y - (this.p.y + PHYS.shoulderY));
    if (dist > (stay ? PHYS.staticReach : PHYS.armLen + PHYS.stretch)) {
      if (stay && dist <= PHYS.dynoReach) {
        this.launch(target);
        return 'dyno';
      }
      return 'tooFar';
    }
    this.startMove(hand, target);
    return null;
  }

  private startMove(hand: 0 | 1, target: Hold): void {
    const fromHold = this.hands[hand];
    const from = fromHold ? v(fromHold.x, fromHold.y) : this.handNow(hand);
    const dist = Math.hypot(target.x - from.x, target.y - from.y);
    this.hands[hand] = null;
    this.shake[hand] = false;
    this.slipT[hand] = 0;
    this.bodyTarget = null;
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
    this.shake = [false, false];
    this.slipT = [0, 0];
    this.moving = null;
    this.footMoving = null;
    this.bodyTarget = null;
    // 뻗던 손은 거둔다: 잡는 건 날아가는 중 누를 때(타이밍)
    this.aim = [null, null];
    this.freeHand = [null, null];
    this.flight = { t: 0, tApex, target, launchY: this.p.y };
  }

  /** 남은 손에서 손 hand로 target까지 뛰어야만 닿는가(걸어서는 안 닿고 뛰면 닿음). 아래 홀드로는 뛰지 않는다 */
  dynoFor(hand: 0 | 1, target: Hold): boolean {
    if (this.status !== 'climbing' || this.flight || target.off || !canHand(target) || target.y < this.p.y) return false;
    const stay = this.hands[hand === 0 ? 1 : 0];
    if (!stay || stay.id === target.id) return false;
    const d = reachDistance(stay, target, hand);
    return d > PHYS.staticReach && d <= PHYS.dynoReach;
  }

  private flightStep(dt: number, events: ClimbEvent[]): void {
    const f = this.flight!;
    f.t += dt;
    // 잡는 건 누를 때(tryCatch). 꼭짓점을 지나 한참이면 떨어진다.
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
    this.footMoving = null;
    this.flight = null;
    this.bodyTarget = null;
    // 뻗던 손도 같이 떨어진다(팔이 홀드에 남아 늘어나 보이지 않게)
    this.aim = [null, null];
    this.freeHand = [null, null];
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

    const handsOn = this.hands[0] !== null || this.hands[1] !== null;
    // 가만히 있으면 굽은 팔이 펴질 때까지 무릎을 굽혀 엉덩이를 내린다(사람이 쉬는 자세)
    const idle = handsOn && !this.moving && !this.bodyTarget && !this.flight;
    if (idle) {
      let short = 0;
      for (const i of [0, 1] as const) {
        const arm = this.armVector(i);
        if (arm && arm.ny < 0.2) short = Math.max(short, PHYS.armLen * 0.96 - arm.len);
      }
      this.relax = Math.max(0, Math.min(PHYS.legLen - 0.42, this.relax + short * dt * 3));
    } else {
      this.relax = Math.max(0, this.relax - dt * 2.5);
    }
    const restLen = PHYS.legLen - this.relax;
    for (const i of [0, 1] as const) {
      const f = this.feet[i];
      if (!f) {
        // 홀드 없는 발: 날거나 손이 없으면 늘어뜨리고, 다른 발이 디뎠으면 옆으로 뻗어 균형(플래깅), 아니면 벽을 민다(스미어)
        const other = this.feet[i === 0 ? 1 : 0];
        const mode: FootMode = this.flight || !handsOn ? 'dangle' : other ? 'flag' : 'smear';
        this.footMode[i] = this.footMoving?.foot === i ? 'dangle' : mode;
        if (mode === 'smear' && this.footMoving?.foot !== i) {
          // 스미어: 무릎을 굽혀 엉덩이 아래 벽에 발바닥을 붙이고 민다. 몸이 올라가 다리가 다 펴지면 더 높이 옮겨 딛는다
          const hx = p.x + SIDE[i] * 0.1;
          const hy = p.y - PHYS.hipY;
          let s = this.smearAt[i];
          const sl = s ? Math.hypot(hx - s.x, hy - s.y) : 0;
          if (!s || sl > PHYS.legLen * 0.95 || sl < 0.3 || s.y > hy - 0.25) {
            s = v(hx + SIDE[i] * PHYS.smearOut, hy - PHYS.smearDrop);
            this.smearAt[i] = s;
          }
          // 엉덩이 바로 아래일수록 잘 받친다
          footSupport += PHYS.smearShare * Math.max(0, 1 - Math.abs(hx - s.x) / 0.9);
        } else this.smearAt[i] = null;
        continue;
      }
      this.smearAt[i] = null;
      const hx = p.x + SIDE[i] * 0.1;
      const hy = p.y - PHYS.hipY;
      const dx = hx - f.x;
      const dy = hy - (f.y + 0.09);
      const len = Math.hypot(dx, dy);
      const heel = dy < PHYS.heelY;
      if (len > PHYS.footReach + PHYS.footCutSlack * 0.5 || dy < -(PHYS.footHigh + 0.12)) {
        this.feet[i] = null;
        this.footMode[i] = 'dangle';
        events.push('footCut');
        continue;
      }
      if (heel) {
        // 뒤꿈치 걸기: 밀지 않고 몸을 홀드 쪽으로 끌어당겨 팔 부담을 던다
        this.footMode[i] = 'heel';
        const pull = Math.max(0, len - 0.45);
        if (len > 1e-3) {
          ax -= (dx / len) * pull * 6;
          ay -= (dy / len) * pull * 6;
        }
        footSupport += PHYS.heelShare * Math.max(0, 1 - Math.max(0, len - PHYS.legLen) / PHYS.footCutSlack);
        continue;
      }
      this.footMode[i] = 'toe';
      if (len < restLen && len > 1e-3) {
        const nx = dx / len;
        const ny = dy / len;
        const vn = vel.x * nx + vel.y * ny;
        const force = Math.max(0, PHYS.legStiff * (restLen - len) - PHYS.legDamp * vn);
        ax += nx * force;
        ay += ny * force;
        legUp += Math.max(0, ny * force);
      }
      // 발이 받쳐 주는 몫: 엉덩이 바로 아래일수록, 다리가 덜 늘어날수록 크다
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
    // 몸통을 끌어 둔 곳으로 무게중심을 옮긴다(팔·몸통 힘)
    const bt = this.bodyTarget;
    if (bt && !this.moving && anyHand && !this.flight) {
      let dx = PHYS.bodyK * (bt.x - p.x) - PHYS.bodyD * vel.x;
      let dy = PHYS.bodyK * (bt.y - p.y) - PHYS.bodyD * vel.y;
      const mag = Math.hypot(dx, dy);
      if (mag > PHYS.bodyMax) {
        dx *= PHYS.bodyMax / mag;
        dy *= PHYS.bodyMax / mag;
      }
      ax += dx;
      ay += dy + Math.max(0, GRAVITY - legUp) * (bt.y > p.y - 0.05 ? 1 : 0.6);
      drive = Math.max(drive, (Math.hypot(dx, dy) / GRAVITY) * (PHYS.bodyEffort / PHYS.driveEffort));
    }
    // 몸을 옮기는 중에는 drive가 흔들림을 잡으므로 벽 저항은 공기 저항만큼만
    const holding = this.moving || (bt && anyHand);
    const damp = this.flight || !anyHand || holding ? PHYS.airDrag : anyFoot ? PHYS.wallDampFeet : PHYS.wallDampHang;
    ax -= vel.x * damp;
    ay -= vel.y * damp;
    vel.x += ax * dt;
    vel.y += ay * dt;

    // 팔(속도): 팔 길이보다 멀면 근육이 몸을 끌어당긴다. 가까워질수록 천천히(튕겨 오르지 않음).
    for (let iter = 0; iter < 2; iter += 1) {
      for (const i of [0, 1] as const) {
        const arm = this.armVector(i);
        // 몸을 옮기는 중에는 drive가 맡고, 손이 어깨보다 낮으면 팔이 몸을 끌어내리지 않는다
        if (!arm || arm.len <= PHYS.armLen || this.moving || (this.bodyTarget && this.bodyTarget.y < this.p.y) || arm.ny > 0) continue;
        // 손을 옮기는 중이 아니면 천천히(잡자마자 몸이 튀어 오르지 않게)
        const want = -Math.min(this.autoFeet ? PHYS.pullSpeed : PHYS.idlePull, (arm.len - PHYS.armLen) * PHYS.pullK);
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
      const arm = this.armVector(i);
      // 편 팔(뼈로 매달림)은 덜 지치고, 굽힌 팔(근육으로 버팀)은 더 지친다
      const straight = arm ? Math.min(1, arm.len / PHYS.armLen) : 1;
      this.bend[i] = 1 + PHYS.bendCost * Math.max(0, 0.93 - straight) / 0.93;
      this.effort[i] = h ? (this.armLoad / nHands / capacity(h)) * this.bend[i] : 0;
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
    // 한 팔이라도 쭉 펴고 매달리면(다른 손은 받치기만) 쉴 수 있다
    const straight = Math.min(this.bend[0], this.bend[1]) <= PHYS.straightRest;
    const resting = Boolean(bothBig) && straight && Math.max(...this.effort) <= PHYS.restEffort && !this.moving && !this.bodyTarget;
    // 한 손 털기: 다른 손이 버티는 동안 뗀 손이 풀린다
    const shaking = (this.shake[0] || this.shake[1]) && !this.moving && (l ?? r) !== null;
    const holdBig = (l ?? r)?.kind !== 'crimp';
    this.resting = resting || (shaking && holdBig);
    const regen = resting ? PHYS.restRegen : shaking ? PHYS.shakeRegen * (holdBig ? 1 : 0.4) : 0;
    this.staminaRate = regen - PHYS.pump * e2;
    this.staminaWhy = this.resting
      ? shaking && !resting ? 'shake' : 'rest'
      : !l || !r ? 'oneHand'
        : !this.feet[0] && !this.feet[1] ? 'noFeet'
          : l.kind === 'crimp' || r.kind === 'crimp' ? 'crimp'
            : !straight ? 'bent' : 'hang';
    this.stamina += this.staminaRate * dt;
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

  /** 디딘 발이 다리를 거의 다 펴 곧 빠질 듯한가(자동 발) */
  private feetStrained(): boolean {
    for (const i of [0, 1] as const) {
      const f = this.feet[i];
      if (!f) continue;
      const dx = this.p.x + SIDE[i] * 0.1 - f.x;
      const dy = this.p.y - PHYS.hipY - (f.y + 0.09);
      if (Math.hypot(dx, dy) > PHYS.legLen + PHYS.footCutSlack * 0.25 && this.feetCanRise()) return true;
    }
    return false;
  }

  /** 지금보다 높이 디딜 발 홀드가 있는가(없으면 다시 고르지 않음: 매 순간 찾지 않게) */
  private feetCanRise(): boolean {
    const hip = v(this.p.x, this.p.y - PHYS.hipY);
    const low = Math.min(this.feet[0]?.y ?? Infinity, this.feet[1]?.y ?? Infinity);
    return this.holds().some((h) => canFoot(h) && h.y > low + 0.05 && hip.y - (h.y + 0.09) > 0.15 && Math.hypot(hip.x - h.x, hip.y - (h.y + 0.09)) <= PHYS.legLen - 0.02);
  }

  /**
   * 발 자리 고르기: 엉덩이 아래 다리가 닿는 홀드 중 높은 곳(구부린 다리가 더 잘 민다).
   * reaching: 손을 뻗는 중(사람 조작)이면 지금 발보다 몸 아래 더 나은 자리가 있을 때도 옮긴다.
   */
  private pickFeet(reaching = false): void {
    const hip = v(this.p.x, this.p.y - PHYS.hipY);
    const handIds = new Set([this.hands[0]?.id, this.hands[1]?.id]);
    const cand = this.holds().filter((h) => {
      if (!canFoot(h) || handIds.has(h.id)) return false;
      const dy = hip.y - (h.y + 0.09);
      return dy > 0.15 && Math.hypot(hip.x - h.x, dy) <= PHYS.legLen - 0.02;
    });
    for (const i of [0, 1] as const) {
      // 높고, 몸 아래에 가까운 홀드일수록 좋다(옆으로 멀리 있는 발은 몸무게를 거의 못 받친다)
      const score = (h: Hold) => {
        const side = (h.x - hip.x) * SIDE[i];
        return h.y - Math.abs(h.x - (hip.x + SIDE[i] * 0.2)) * 0.6 + (side > -0.1 ? 0.2 : 0);
      };
      let best: Hold | null = null;
      let bestScore = -Infinity;
      for (const h of cand) {
        const sc = score(h);
        if (sc > bestScore) {
          best = h;
          bestScore = sc;
        }
      }
      // 지금 발이 아직 버틸 만하고 새 자리가 크게 낫지 않으면 그대로 둔다(발이 깜빡이며 바뀌지 않게)
      const cur = this.feet[i];
      if (cur) {
        const dy = hip.y - (cur.y + 0.09);
        const holds = dy > 0.1 && Math.hypot(hip.x - cur.x, dy) <= PHYS.legLen + PHYS.footCutSlack * 0.5;
        if (holds && !reaching && !cand.some((h) => h.y > cur.y + 0.3)) continue;
        if (holds && reaching && (!best || bestScore < score(cur) + 0.3)) continue;
        // 손을 뻗는 중 옮길 곳이 없으면 디딘 발은 그대로(빠질지는 다리 길이가 정한다)
        if (reaching && !best) continue;
      }
      this.feet[i] = best;
    }
  }

  // ───────── 그리기용 자세 ─────────

  private handRest(i: 0 | 1): Vec2 {
    return v(this.p.x + SIDE[i] * 0.3, this.p.y + PHYS.shoulderY - 0.35);
  }

  /** 지금 그려진 손 자리 */
  private handNow(i: 0 | 1): Vec2 {
    const h = i === 0 ? this.pose.handL : this.pose.handR;
    return v(h.x, h.y);
  }

  private shakeT = 0;

  private syncPose(dt: number): void {
    const pose = this.pose;
    pose.body = v(this.p.x, this.p.y);
    const out: [Vec2, Vec2] = [v(0, 0), v(0, 0)];
    for (const i of [0, 1] as const) {
      const h = this.hands[i];
      const other = this.hands[i === 0 ? 1 : 0];
      if (h) {
        out[i] = v(h.x + (other?.id === h.id ? SIDE[i] * 0.08 : 0), h.y);
      } else if (this.freeHand[i]) {
        out[i] = v(this.freeHand[i]!.x, this.freeHand[i]!.y);
      } else if (this.moving && this.moving.hand === i) {
        const m = this.moving;
        const k = 1 - (1 - Math.min(1, m.t / m.dur)) ** 2;
        out[i] = v(m.from.x + (m.target.x - m.from.x) * k, m.from.y + (m.target.y - m.from.y) * k + Math.sin(k * Math.PI) * 0.12);
      } else if (this.flight) {
        // 날 때: 팔을 뻗어 위로(목표가 있으면 그쪽으로)
        const sx = this.p.x + SIDE[i] * 0.15;
        const sy = this.p.y + PHYS.shoulderY;
        const t = this.flight.target ?? v(sx + SIDE[i] * 0.25 + this.vel.x * 0.15, sy + 1);
        const len = Math.hypot(t.x - sx, t.y - sy) || 1;
        const reach = Math.min(len, PHYS.armLen);
        out[i] = v(sx + ((t.x - sx) / len) * reach + SIDE[i] * 0.06, sy + ((t.y - sy) / len) * reach);
      } else if (this.shake[i]) {
        // 손 털기: 허리 옆에서 흔든다
        out[i] = v(this.p.x + SIDE[i] * 0.32 + Math.sin(this.shakeT * 24) * 0.05, this.p.y - 0.2 + Math.cos(this.shakeT * 19) * 0.03);
      } else if (this.status === 'fallen') {
        out[i] = v(this.p.x + SIDE[i] * 0.45, this.p.y + 0.55);
      } else {
        out[i] = this.handRest(i);
      }
    }
    this.shakeT += dt;
    pose.handL = out[0];
    pose.handR = out[1];
    pose.shake = [this.shake[0], this.shake[1]];
    pose.pump = this.status === 'climbing' ? Math.max(0, Math.min(1, (0.35 - this.meter) / 0.25)) : 0;
    pose.footMode = [this.footMode[0], this.footMode[1]];
    // 발은 부드럽게 옮겨 디딘다
    const k = Math.min(1, dt * 14);
    for (const i of [0, 1] as const) {
      const fm = this.footMoving;
      if (fm && fm.foot === i) {
        const k2 = 1 - (1 - Math.min(1, fm.t / fm.dur)) ** 2;
        this.footPos[i] = v(fm.from.x + (fm.target.x - fm.from.x) * k2, fm.from.y + (fm.target.y - fm.from.y) * k2 + Math.sin(k2 * Math.PI) * 0.1);
        continue;
      }
      const f = this.feet[i];
      const s = this.footMode[i] === 'smear' ? this.smearAt[i] : null;
      if (!f) {
        this.footPos[i] = null;
        // 스미어 발: 벽 자리에 붙어 있고, 옮겨 디딜 때는 살짝 들었다 놓는다
        const sp = this.smearPos[i];
        if (!s) this.smearPos[i] = null;
        else if (!sp || Math.hypot(s.x - sp.x, s.y - sp.y) < 0.01) this.smearPos[i] = v(s.x, s.y);
        else {
          const d = Math.hypot(s.x - sp.x, s.y - sp.y);
          const step = Math.min(d, dt * 3.2);
          this.smearPos[i] = v(sp.x + ((s.x - sp.x) / d) * step, sp.y + ((s.y - sp.y) / d) * step + (d > 0.05 ? 0.004 : 0));
        }
        continue;
      }
      // 벽을 밀던 발은 그 자리에서 홀드로 옮겨 디딘다(순간이동하지 않게)
      const cur = this.footPos[i] ?? this.smearPos[i];
      this.smearPos[i] = null;
      this.footPos[i] = cur ? v(cur.x + (f.x - cur.x) * k, cur.y + (f.y - cur.y) * k) : v(f.x, f.y);
    }
    pose.feet = [this.footPos[0] ? { ...this.footPos[0] } : null, this.footPos[1] ? { ...this.footPos[1] } : null];
    pose.smear = [this.smearPos[0] ? { ...this.smearPos[0] } : null, this.smearPos[1] ? { ...this.smearPos[1] } : null];
    pose.airborne = this.flight !== null || this.status === 'fallen';
    if (pose.airborne) pose.footMode = ['dangle', 'dangle'];
  }
}
