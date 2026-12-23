import { WALL } from '../config';
import type { Pose, Vec2 } from '../logic/climb';
import type { Hold } from '../logic/wall';
import { Figure2D, type LimbSpots } from './figure2d';

/**
 * 2D 화면: 벽을 정면에서 본 평면 그림(캔버스 2D). 좌표는 벽 미터(y 위쪽).
 * 카메라는 등반가를 따라 위아래(좁은 화면이면 좌우도)로 움직인다.
 */
const C = {
  wall: '#ece3d4',
  seam: '#d8cab3',
  bolt: '#c4b296',
  side: '#d3c7b4',
  sideEdge: '#b9ab95',
  mat: '#3d4757',
  matTop: '#536074',
  ink: '#241a3a',
  pink: '#ff4f9a',
  cream: '#fff6e6',
};
const DEFAULT_COLOR: Record<Hold['kind'], string> = { jug: '#2fa58a', crimp: '#e0a531', foot: '#8f86c0', top: '#e0553a' };
/** 홀드 크기(가로·세로 반지름, m) */
export const HOLD_SIZE: Record<Hold['kind'], [number, number]> = { jug: [0.15, 0.11], crimp: [0.12, 0.055], foot: [0.07, 0.055], top: [0.2, 0.14] };

function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}

interface Puff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

/** 끌기 표시: 어디서 어디로(벽 좌표), 무엇을 끄는지 */
export interface DragMark {
  from: Vec2;
  to: Vec2;
  kind: 'limb' | 'body' | 'charge';
  /** 놓으면 잡을 홀드 */
  target: Hold | null;
  /** 손가락이 가리킨 곳(보정 전). 홀드 커서가 여기서 홀드로 끌리는 선을 그린다 */
  aim?: Vec2;
  /** 놓으면 뛰어 잡는 홀드(노란 커서) */
  dyno?: boolean;
}

/** 뛰어 잡기 타이밍: 날아가는 중 잡을 홀드와 꼭짓점까지 남은 시간(음수면 지남) */
export interface DynoTiming {
  target: Hold;
  /** 꼭짓점 시각 − 지금(초) */
  toApex: number;
  /** 완벽한 잡기 창(±초) */
  window: number;
}

/** 계획한 홀드 번호. next = 다음에 잡을 것, done = 계획대로 잡음 */
export interface PlanMark {
  x: number;
  y: number;
  n: number;
  state: 'next' | 'todo' | 'done';
}

export class Wall2D {
  private readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private readonly figure = new Figure2D();
  private holds: readonly Hold[] = [];
  private reach: readonly Hold[] = [];
  private dyno: readonly Hold[] = [];
  private footRings: readonly Hold[] = [];
  private bestY: number | null = null;
  private pose: Pose | null = null;
  private fallen = false;
  private puffs: Puff[] = [];
  private shake = 0;
  private time = 0;
  private cam = { x: 0, y: 3 };
  private shakeOff = { x: 0, y: 0 };
  drag: DragMark | null = null;
  timing: DynoTiming | null = null;
  /** 루트 읽기에서 정한 손 순서(베타): 홀드 옆 번호 스티커 */
  plan: PlanMark[] = [];
  /** 아래쪽 손 조종판 높이(px). 0이면 없음(마우스). 등반가는 조종판 위쪽 가운데에 보인다 */
  padH = 0;
  /** 아래쪽 맨 윗줄(px): 알림 글자 자리. 벽·사람·조종판을 가리지 않게 따로 비워 둔다 */
  static readonly LANE = 40;
  /** 조종판을 그리는지(휴대폰). 아니면 아래쪽은 알림 줄만 */
  pads = false;
  /** 발 조종판도 있는지(고급 모드). 있으면 위 줄은 손, 아래 줄은 발 */
  padFeet = false;
  /** 조종판(왼손·오른손·왼발·오른발)마다 누르고 있는 손가락 자리(화면 px), 없으면 null */
  padFinger: (Vec2 | null)[] = [null, null, null, null];
  /** 눌러 고른 팔다리(굵게 표시) */
  selected: 'handL' | 'handR' | 'footL' | 'footR' | 'body' | null = null;
  private W = 1;
  private H = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  /** 1m가 몇 픽셀인지: 휴대폰 세로는 폭 5.4m, 넓은 화면은 높이 8.6m가 보이게. */
  get scale(): number {
    return Math.max(20, Math.min(this.W / 5.4, this.H / 8.6));
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.W = Math.max(1, this.canvas.clientWidth);
    this.H = Math.max(1, this.canvas.clientHeight);
    const bw = Math.round(this.W * dpr);
    const bh = Math.round(this.H * dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
  }

  syncHolds(holds: readonly Hold[]): void {
    this.holds = holds.slice();
  }

  showRings(reach: readonly Hold[], dyno: readonly Hold[], feet: readonly Hold[] = []): void {
    this.reach = reach.slice();
    this.dyno = dyno.slice();
    this.footRings = feet.slice();
  }

  /** 마지막으로 그린 손·발·몸통 자리(벽 미터). 아직 안 그렸으면 null. */
  get spots(): LimbSpots | null {
    return this.figure.spots;
  }

  setBest(height: number | null, startY: number): void {
    this.bestY = height !== null && height > 0.5 ? startY + height : null;
  }

  setClimber(pose: Pose | null, fallen = false): void {
    this.pose = pose;
    this.fallen = fallen;
  }

  puff(x: number, y: number, count = 8, color = '#ffffff'): void {
    for (let i = 0; i < count; i += 1) {
      this.puffs.push({
        x: x + (Math.random() - 0.5) * 0.2,
        y: y + (Math.random() - 0.5) * 0.2,
        vx: (Math.random() - 0.5) * 1.6,
        vy: Math.random() * 1.2 - 0.2,
        life: 0.6 + Math.random() * 0.3,
        color,
      });
    }
    if (this.puffs.length > 120) this.puffs.splice(0, this.puffs.length - 120);
  }

  addShake(amount: number): void {
    this.shake = Math.min(0.5, this.shake + amount);
  }

  /** 카메라가 따라갈 곳. instant면 바로 옮긴다. */
  update(dt: number, focus: Vec2, instant: boolean, reducedMotion: boolean): void {
    this.time += dt;
    const s = this.scale;
    const halfW = this.W / 2 / s;
    const halfH = this.H / 2 / s;
    // 등반가가 화면 가운데보다 조금 아래(위쪽 홀드가 더 보이게), 바닥 매트는 조금만
    const padM = this.padH / s;
    const ty = Math.max(halfH - 1.1 - padM, focus.y + 0.9 - padM / 2);
    const room = WALL.halfWidth + 0.4 - halfW;
    const tx = room > 0 ? Math.max(-room, Math.min(room, focus.x * 0.8)) : 0;
    const k = instant ? 1 : 1 - Math.exp(-dt * 4);
    this.cam.x += (tx - this.cam.x) * k;
    this.cam.y += (ty - this.cam.y) * k;
    this.shakeOff.x = reducedMotion ? 0 : (Math.random() - 0.5) * this.shake * 0.5;
    this.shakeOff.y = reducedMotion ? 0 : (Math.random() - 0.5) * this.shake * 0.5;
    this.shake = Math.max(0, this.shake - dt * 1.6);
    for (const p of this.puffs) {
      p.life -= dt;
      p.vy -= 2.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.puffs = this.puffs.filter((p) => p.life > 0);
  }

  /** 화면 비율 좌표(-1..1, 위가 +) → 벽 위 점. */
  pointOnWall(ndcX: number, ndcY: number): Vec2 {
    const s = this.scale;
    return { x: this.cam.x + (ndcX * this.W) / 2 / s, y: this.cam.y + (ndcY * this.H) / 2 / s };
  }

  /** 벽 위 점 → 화면 좌표(픽셀). */
  toScreen(x: number, y: number): Vec2 {
    const s = this.scale;
    return { x: this.W / 2 + (x - this.cam.x) * s, y: this.H / 2 - (y - this.cam.y) * s };
  }

  /** 화면 1픽셀이 벽 몇 m인지 */
  get worldPerPixel(): number {
    return 1 / this.scale;
  }

  get stats(): { holds: number; particles: number } {
    return { holds: this.holds.length, particles: this.puffs.length };
  }

  render(): void {
    this.resize();
    const ctx = this.ctx;
    const dpr = this.canvas.width / this.W;
    const W = this.W;
    const H = this.H;
    const s = this.scale;
    const camX = this.cam.x + this.shakeOff.x;
    const camY = this.cam.y + this.shakeOff.y;
    const X = (x: number) => W / 2 + (x - camX) * s;
    const Y = (y: number) => H / 2 - (y - camY) * s;
    const yTop = camY + H / 2 / s;
    const yBottom = camY - H / 2 / s;
    const xLeft = camX - W / 2 / s;
    const xRight = camX + W / 2 / s;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 옆벽·벽
    ctx.fillStyle = C.side;
    ctx.fillRect(0, 0, W, H);
    const hw = WALL.halfWidth;
    ctx.fillStyle = C.wall;
    ctx.fillRect(X(-hw), 0, X(hw) - X(-hw), H);
    ctx.fillStyle = C.sideEdge;
    ctx.fillRect(X(-hw) - 6, 0, 6, H);
    ctx.fillRect(X(hw), 0, 6, H);
    // 판 이음새·볼트 구멍
    ctx.strokeStyle = C.seam;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let x = -hw; x <= hw + 1e-6; x += 1.2) {
      ctx.moveTo(X(x), 0);
      ctx.lineTo(X(x), H);
    }
    for (let y = Math.floor(yBottom / 1.2) * 1.2; y <= yTop; y += 1.2) {
      ctx.moveTo(X(-hw), Y(y));
      ctx.lineTo(X(hw), Y(y));
    }
    ctx.stroke();
    ctx.fillStyle = C.bolt;
    const br = Math.max(1, 0.014 * s);
    for (let y = Math.floor(yBottom / 0.3) * 0.3 + 0.15; y <= yTop; y += 0.3) {
      for (let x = -hw + 0.15; x < hw; x += 0.3) {
        if (x < xLeft - 0.1 || x > xRight + 0.1) continue;
        ctx.fillRect(X(x) - br, Y(y) - br, br * 2, br * 2);
      }
    }
    // 높이 눈금(5m마다)
    ctx.font = `${Math.max(13, 0.2 * s)}px Jua, sans-serif`;
    ctx.textBaseline = 'middle';
    for (let y = Math.ceil(Math.max(1, yBottom) / 5) * 5; y <= yTop; y += 5) {
      const lx = Math.max(X(-hw), 8);
      ctx.fillStyle = C.sideEdge;
      ctx.fillRect(lx, Y(y) - 1, 0.35 * s, 2);
      ctx.fillStyle = '#8c7d68';
      ctx.fillText(`${y}m`, lx + 0.42 * s, Y(y));
    }
    // 최고 기록 줄
    if (this.bestY !== null && this.bestY > yBottom && this.bestY < yTop) {
      ctx.strokeStyle = C.pink;
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(X(-hw), Y(this.bestY));
      ctx.lineTo(X(hw), Y(this.bestY));
      ctx.stroke();
      ctx.setLineDash([]);
      this.sticker('최고', Math.min(X(hw), W) - 0.5 * s, Y(this.bestY), C.pink, C.cream);
    }
    // 바닥 매트
    if (yBottom < 0.2) {
      ctx.fillStyle = C.mat;
      ctx.fillRect(0, Y(0), W, H - Y(0));
      ctx.fillStyle = C.matTop;
      ctx.fillRect(0, Y(0), W, 0.12 * s);
    }

    // 홀드
    for (const h of this.holds) {
      if (h.y < yBottom - 0.5 || h.y > yTop + 0.5 || h.x < xLeft - 0.5 || h.x > xRight + 0.5) continue;
      this.drawHold(h, X(h.x), Y(h.y), s);
    }
    // 루트 읽기 계획: 번호 스티커(다음에 잡을 것은 분홍, 잡은 것은 흐리게)
    for (const m of this.plan) {
      if (m.y < yBottom - 0.5 || m.y > yTop + 0.5) continue;
      const cx = X(m.x) - 0.2 * s;
      const cy = Y(m.y) - 0.17 * s;
      const r = Math.max(10, 0.12 * s) * (m.state === 'next' ? 1 + Math.sin(this.time * 6) * 0.08 : 1);
      ctx.globalAlpha = m.state === 'done' ? 0.45 : 1;
      ctx.fillStyle = m.state === 'next' ? C.pink : m.state === 'done' ? '#9fd8b8' : C.cream;
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = Math.max(2, 0.025 * s);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = m.state === 'next' ? C.cream : C.ink;
      ctx.font = `${Math.round(r * 1.15)}px Jua, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.state === 'done' ? '✓' : String(m.n), cx, cy + 1);
      ctx.textAlign = 'left';
      ctx.globalAlpha = 1;
    }
    // 닿는 홀드 고리(점선은 뛰어야 닿는 곳)
    const pulse = 1 + Math.sin(this.time * 6) * 0.06;
    for (const [list, dyn] of [[this.reach, false], [this.dyno, true]] as const) {
      for (const h of list) {
        const r = (HOLD_SIZE[h.kind][0] + 0.09) * s * pulse;
        ctx.lineWidth = Math.max(2, 0.03 * s);
        ctx.setLineDash(dyn ? [6, 5] : []);
        ctx.strokeStyle = dyn ? '#e7a91e' : 'rgba(36,26,58,0.75)';
        ctx.beginPath();
        ctx.arc(X(h.x), Y(h.y), r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // 발이 닿는 홀드: 옅은 점 고리
    ctx.setLineDash([2, 5]);
    ctx.strokeStyle = 'rgba(36,26,58,0.45)';
    ctx.lineWidth = Math.max(1.5, 0.022 * s);
    for (const h of this.footRings) {
      ctx.beginPath();
      ctx.arc(X(h.x), Y(h.y), (HOLD_SIZE[h.kind][0] + 0.06) * s, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 등반가
    if (this.pose) {
      ctx.save();
      ctx.translate(X(0), Y(0));
      ctx.scale(s, -s);
      this.figure.draw(ctx, this.pose, this.fallen, this.selected, this.time);
      ctx.restore();
    }

    // 끌기 표시
    const d = this.drag;
    if (d) {
      const color = d.kind === 'charge' ? '#e7a91e' : d.kind === 'body' ? C.pink : C.ink;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(3, 0.04 * s);
      ctx.lineCap = 'round';
      ctx.setLineDash(d.kind === 'limb' ? [8, 7] : []);
      ctx.beginPath();
      ctx.moveTo(X(d.from.x), Y(d.from.y));
      ctx.lineTo(X(d.to.x), Y(d.to.y));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(X(d.to.x), Y(d.to.y), Math.max(6, 0.08 * s), 0, Math.PI * 2);
      ctx.fill();
      if (d.target) this.drawHoldCursor(d.aim ?? d.to, d.target, X, Y, !!d.dyno);
      else if (d.kind === 'limb') {
        // 잡을 홀드가 없음: 빈 원으로 "여긴 빈 벽"을 알린다
        ctx.strokeStyle = 'rgba(42,31,61,0.45)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.arc(X(d.to.x), Y(d.to.y), Math.max(14, 0.22 * s), 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (d.kind === 'charge') {
        // 놓으면 날아갈 쪽
        const ax = d.from.x + (d.from.x - d.to.x) * 1.6;
        const ay = d.from.y + (d.from.y - d.to.y) * 1.6;
        ctx.strokeStyle = 'rgba(231,169,30,0.6)';
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.moveTo(X(d.from.x), Y(d.from.y));
        ctx.lineTo(X(ax), Y(ay));
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (this.timing) this.drawTiming(this.timing, X, Y);

    // 분필 가루
    for (const p of this.puffs) {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life)) * 0.85;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(X(p.x), Y(p.y), Math.max(2, 0.05 * s), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (this.pads && this.padH > 0) this.drawPads();
  }

  /** 아래쪽 손 조종판 둘: 왼쪽 = 왼손, 오른쪽 = 오른손 */
  /** 조종판 i(0 왼손·1 오른손·2 왼발·3 오른발)의 화면 자리. 없는 판이면 null */
  padRect(i: number): { x: number; y: number; w: number; h: number } | null {
    if (!this.pads || this.padH <= Wall2D.LANE || (i >= 2 && !this.padFeet)) return null;
    const gap = 10;
    const rows = this.padFeet ? 2 : 1;
    const w = (this.W - gap * 3) / 2;
    const area = this.padH - Wall2D.LANE;
    const rowH = (area - gap * rows) / rows;
    const row = i >= 2 ? 1 : 0;
    return { x: gap + (i % 2) * (w + gap), y: this.H - area + row * (rowH + gap), w, h: rowH };
  }

  /** 화면 점(px)이 있는 조종판 번호. 판 영역 밖이면 null */
  padAt(x: number, y: number): number | null {
    if (!this.pads || this.padH <= 0 || y < this.H - this.padH) return null;
    const col = x < this.W / 2 ? 0 : 1;
    const second = this.padRect(2);
    return second && y >= second.y - 5 ? col + 2 : col;
  }


  /** 홀드 커서: 놓으면 잡을 홀드를 조준경처럼 표시하고, 조준점에서 그 홀드로 끌려가는 선(보정)을 그린다 */
  private drawHoldCursor(aim: Vec2, h: Hold, X: (x: number) => number, Y: (y: number) => number, dyno = false): void {
    const { ctx } = this;
    const ink = dyno ? '#e7a91e' : C.pink;
    const s = this.scale;
    const hx = X(h.x);
    const hy = Y(h.y);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 8);
    const r = (HOLD_SIZE[h.kind][0] + 0.1) * s + 3 + pulse * 3;
    // 보정선: 조준점이 홀드에서 벗어나 있으면 홀드 쪽으로 끌리는 모습
    const dx = hx - X(aim.x);
    const dy = hy - Y(aim.y);
    if (Math.hypot(dx, dy) > r * 0.6) {
      ctx.strokeStyle = dyno ? 'rgba(231,169,30,0.8)' : 'rgba(233,79,130,0.7)';
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(X(aim.x), Y(aim.y));
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(X(aim.x), Y(aim.y), 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 은은한 채움 + 고리
    ctx.fillStyle = dyno ? `rgba(231,169,30,${0.14 + pulse * 0.1})` : `rgba(233,79,130,${0.12 + pulse * 0.1})`;
    ctx.beginPath();
    ctx.arc(hx, hy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(3, 0.035 * s);
    ctx.beginPath();
    ctx.arc(hx, hy, r, 0, Math.PI * 2);
    ctx.stroke();
    // 네 귀퉁이 꺾쇠(조준경)
    const k = r + 6 + (1 - pulse) * 4;
    const L = Math.max(7, r * 0.45);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      ctx.beginPath();
      ctx.moveTo(hx + sx * k, hy + sy * (k - L));
      ctx.lineTo(hx + sx * k, hy + sy * k);
      ctx.lineTo(hx + sx * (k - L), hy + sy * k);
      ctx.stroke();
    }
    if (dyno) this.sticker('놓으면 뛰어요', hx, hy - r - Math.max(16, 0.26 * s), '#ffd23f', C.ink);
  }

  /** 뛰어 잡기 타이밍 고리: 꼭짓점에 가까울수록 홀드로 줄어들고, 완벽한 잡기 창이면 초록 + "지금!" */
  private drawTiming(t: DynoTiming, X: (x: number) => number, Y: (y: number) => number): void {
    const { ctx } = this;
    const s = this.scale;
    const hx = X(t.target.x);
    const hy = Y(t.target.y);
    const base = (HOLD_SIZE[t.target.kind][0] + 0.08) * s;
    const now = Math.abs(t.toApex) <= t.window;
    ctx.lineWidth = Math.max(3, 0.04 * s);
    ctx.strokeStyle = now ? '#2fb67c' : '#e7a91e';
    ctx.beginPath();
    ctx.arc(hx, hy, base + Math.min(2.2, Math.abs(t.toApex) * 3.2) * s, 0, Math.PI * 2);
    ctx.stroke();
    // 목표 고리(여기에 맞으면 꼭짓점)
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(36,26,58,0.6)';
    ctx.beginPath();
    ctx.arc(hx, hy, base, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (now) this.sticker('지금!', hx, hy - base - Math.max(16, 0.26 * s), '#2fb67c', C.cream);
  }

  private drawPads(): void {
    const ctx = this.ctx;
    const labels = ['왼손', '오른손', '왼발', '오른발'];
    // 조종판 띠(알림 줄 포함)는 벽과 구분되게 어둡게 깐다
    ctx.fillStyle = 'rgba(36,26,58,0.82)';
    ctx.fillRect(0, this.H - this.padH, this.W, this.padH);
    for (let i = 0; i < 4; i += 1) {
      const r = this.padRect(i);
      if (!r) continue;
      const { x, y, w } = r;
      const on = this.padFinger[i] !== null;
      ctx.fillStyle = on ? 'rgba(255,246,230,0.92)' : 'rgba(255,246,230,0.72)';
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(x, y, w, r.h, 18);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = on ? C.pink : 'rgba(36,26,58,0.55)';
      ctx.font = `${Math.round(Math.min(22, Math.max(15, r.h * 0.16)))}px Jua, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labels[i], x + w / 2, y + Math.min(22, r.h * 0.28));
      ctx.fillStyle = 'rgba(36,26,58,0.4)';
      ctx.font = `${Math.round(Math.min(14, Math.max(11, r.h * 0.1)))}px Jua, sans-serif`;
      ctx.fillText(i < 2 ? '밀어서 뻗기' : '밀어서 디디기', x + w / 2, y + r.h - Math.min(18, r.h * 0.22));
      const f = this.padFinger[i];
      if (f) {
        ctx.fillStyle = C.pink;
        ctx.beginPath();
        ctx.arc(f.x, f.y, 14, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private sticker(text: string, cx: number, cy: number, bg: string, fg: string, s = this.scale): void {
    const ctx = this.ctx;
    ctx.font = `${Math.max(12, 0.17 * s)}px Jua, sans-serif`;
    const tw = ctx.measureText(text).width + 0.2 * s;
    const th = Math.max(20, 0.28 * s);
    ctx.fillStyle = bg;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = Math.max(2, 0.03 * s);
    ctx.beginPath();
    ctx.roundRect(cx - tw / 2, cy - th / 2, tw, th, th / 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 1);
    ctx.textAlign = 'left';
  }

  /** 설명용 홀드 그림(플레이 방법의 홀드 표). 벽에 그리는 것과 같은 모양·색·스티커. */
  holdIcon(canvas: HTMLCanvasElement, h: Hold): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 64;
    const hh = canvas.clientHeight || 56;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.wall;
    ctx.fillRect(0, 0, w, hh);
    const s = h.kind === 'top' ? 70 : 120;
    const prev = this.ctx;
    this.ctx = ctx;
    try {
      const cy = h.kind === 'top' ? hh * 0.32 : h.rest ? hh * 0.64 : hh / 2;
      this.drawHold({ ...h, rest: false }, w / 2, cy, s);
      if (h.rest) this.sticker('쉼', w / 2, hh * 0.24, '#bfe8f5', C.ink, 70);
    } finally {
      this.ctx = prev;
    }
  }

  private drawHold(h: Hold, cx: number, cy: number, s: number): void {
    const ctx = this.ctx;
    const [rx, ry] = HOLD_SIZE[h.kind];
    const base = h.color ?? DEFAULT_COLOR[h.kind];
    const color = h.off ? mix(base, C.wall, 0.55) : base;
    const n = 10;
    let seed = (Math.abs(h.id) * 9301 + 49297) % 233280;
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    const rot = rnd() * Math.PI * 0.3;
    const pts: [number, number][] = [];
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * Math.PI * 2;
      const k = 0.82 + rnd() * 0.3;
      const lx = Math.cos(a) * rx * k;
      const ly = Math.sin(a) * ry * k;
      pts.push([lx * Math.cos(rot) - ly * Math.sin(rot), lx * Math.sin(rot) + ly * Math.cos(rot)]);
    }
    const path = (dx: number, dy: number) => {
      ctx.beginPath();
      for (let i = 0; i <= n; i += 1) {
        const a = pts[i % n];
        const b = pts[(i + 1) % n];
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        if (i === 0) ctx.moveTo(cx + dx + mx * s, cy + dy - my * s);
        else ctx.quadraticCurveTo(cx + dx + a[0] * s, cy + dy - a[1] * s, cx + dx + mx * s, cy + dy - my * s);
      }
      ctx.closePath();
    };
    if (!h.off) {
      ctx.fillStyle = 'rgba(60,45,30,0.18)';
      path(0.035 * s, 0.045 * s);
      ctx.fill();
    }
    ctx.fillStyle = color;
    path(0, 0);
    ctx.fill();
    ctx.save();
    path(0, 0);
    ctx.clip();
    ctx.fillStyle = mix(color, '#000000', 0.18);
    ctx.fillRect(cx - rx * s * 1.5, cy + ry * s * 0.15, rx * s * 3, ry * s * 2);
    ctx.restore();
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.beginPath();
    ctx.ellipse(cx - rx * s * 0.3, cy - ry * s * 0.35, rx * s * 0.32, ry * s * 0.22, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(43,38,34,0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1.2, 0.018 * s), 0, Math.PI * 2);
    ctx.fill();
    if (h.kind === 'top') this.sticker('TOP', cx, cy + (ry + 0.22) * s, C.pink, C.cream, s);
    // 쉬는 자리: 두 손 모아 팔을 펴고 쉴 곳(루트 읽기에서 미리 찾게)
    else if (h.rest && !h.off) this.sticker('쉼', cx + (rx + 0.2) * s, cy - (ry + 0.08) * s, '#bfe8f5', C.ink, s);
  }
}
