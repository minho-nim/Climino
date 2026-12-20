import type { Vec2, Pose } from '../logic/climb';
import type { Hold } from '../logic/wall';
import { WALL } from '../config';
import type { Climber } from './Climber';
import type { World } from './World';

/**
 * 2D 그림 시안(임시, ?look=flat2d). 3D 화면 위에 평면 일러스트를 덮어 그린다.
 * 물리·입력은 그대로(정면 카메라로 3D와 같은 좌표를 쓴다).
 * shortcut: 시안 비교용 덮개 그림, 2D로 정하면 three.js를 빼고 이 그리기를 본 렌더러로 옮긴다.
 */
const C = {
  wall: '#ece3d4',
  seam: '#d8cab3',
  bolt: '#c4b296',
  side: '#d3c7b4',
  sideEdge: '#b9ab95',
  mat: '#3d4757',
  matTop: '#536074',
  ink: '#2b2622',
  skin: '#d9a27f',
  skinDark: '#c38c6a',
  shirt: '#d65f3a',
  shirtDark: '#b84d2d',
  pants: '#384152',
  pantsDark: '#2b3240',
  shoe: '#2b2b2e',
  sole: '#e7c64a',
  hair: '#2a2320',
  chalk: '#f4f1ea',
  bag: '#4f7a8a',
};
const DEFAULT_COLOR: Record<Hold['kind'], string> = { jug: '#2fa58a', crimp: '#e0a531', foot: '#8f86c0', top: '#e0553a' };
const SIZE: Record<Hold['kind'], [number, number]> = { jug: [0.15, 0.11], crimp: [0.12, 0.055], foot: [0.065, 0.055], top: [0.2, 0.14] };

function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}

function shade(hex: string, k: number): string {
  return k < 0 ? mix(hex, '#000000', -k) : mix(hex, '#ffffff', k);
}

/** 두 마디 팔다리: 뿌리→끝, 굽는 쪽(bend) 부호. 관절 위치를 돌려준다. */
function ik(root: Vec2, end: Vec2, a: number, b: number, bend: number): Vec2 {
  const dx = end.x - root.x;
  const dy = end.y - root.y;
  const d = Math.min(Math.hypot(dx, dy), a + b - 1e-3);
  const base = Math.atan2(dy, dx);
  const cos = (a * a + d * d - b * b) / (2 * a * d || 1);
  const ang = base + bend * Math.acos(Math.max(-1, Math.min(1, cos)));
  return { x: root.x + Math.cos(ang) * a, y: root.y + Math.sin(ang) * a };
}

export function installFlat2d(world: World, climber: Climber): () => void {
  const host = document.getElementById('game-canvas')!;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  host.after(canvas);
  const ctx = canvas.getContext('2d')!;

  // 그릴 것들을 3D 쪽 호출에서 엿듣는다
  let holds: readonly Hold[] = [];
  let reach: readonly Hold[] = [];
  let dyno: readonly Hold[] = [];
  let pose: Pose | null = null;
  let fallen = false;
  const w = world as unknown as {
    syncHolds: (h: readonly Hold[]) => void;
    showRings: (r: readonly Hold[], d: readonly Hold[]) => void;
  };
  const sync = w.syncHolds.bind(world);
  w.syncHolds = (h) => {
    holds = h.slice();
    sync(h);
  };
  const rings = w.showRings.bind(world);
  w.showRings = (r, d) => {
    reach = r.slice();
    dyno = d.slice();
    rings(r, d);
  };
  const cu = climber.update.bind(climber);
  climber.update = (p, feet, dt, f) => {
    pose = p;
    fallen = f;
    cu(p, feet, dt, f);
  };

  let time = 0;
  let last = performance.now();

  return () => {
    const now = performance.now();
    time += Math.min(0.05, (now - last) / 1000);
    last = now;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 벽 좌표(m) → 화면(px): 정면 카메라라 거의 직선 관계
    const o = world.toScreen(0, 0, W, H);
    const p1 = world.toScreen(1, 1, W, H);
    const s = p1.x - o.x;
    const X = (x: number) => o.x + x * s;
    const Y = (y: number) => o.y - y * s;
    const yTop = (o.y - 0) / s;
    const yBottom = (o.y - H) / s;
    const xLeft = -o.x / s;
    const xRight = (W - o.x) / s;

    // 옆벽
    ctx.fillStyle = C.side;
    ctx.fillRect(0, 0, W, H);
    // 벽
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
        ctx.beginPath();
        ctx.arc(X(x), Y(y), br, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // 높이 표시
    ctx.font = `${Math.max(12, 0.18 * s)}px Jua, sans-serif`;
    ctx.textBaseline = 'middle';
    for (let y = Math.ceil(Math.max(1, yBottom) / 5) * 5; y <= yTop; y += 5) {
      ctx.fillStyle = C.sideEdge;
      ctx.fillRect(X(-hw), Y(y) - 1, 0.35 * s, 2);
      ctx.fillStyle = '#8c7d68';
      ctx.fillText(`${y}m`, X(-hw) + 0.42 * s, Y(y));
    }
    // 바닥 매트
    if (yBottom < 0.2) {
      ctx.fillStyle = C.mat;
      ctx.fillRect(0, Y(0), W, H - Y(0));
      ctx.fillStyle = C.matTop;
      ctx.fillRect(0, Y(0), W, 0.12 * s);
    }

    // 홀드
    for (const h of holds) {
      if (h.y < yBottom - 0.5 || h.y > yTop + 0.5 || h.x < xLeft - 0.5 || h.x > xRight + 0.5) continue;
      drawHold(h);
    }
    // 닿는 홀드 고리
    const pulse = 1 + Math.sin(time * 6) * 0.06;
    for (const [list, dyn] of [[reach, false], [dyno, true]] as const) {
      for (const h of list) {
        const r = (SIZE[h.kind][0] + 0.09) * s * pulse;
        ctx.lineWidth = Math.max(2, 0.03 * s);
        ctx.setLineDash(dyn ? [6, 5] : []);
        ctx.strokeStyle = dyn ? '#e7b52e' : 'rgba(43,38,34,0.85)';
        ctx.beginPath();
        ctx.arc(X(h.x), Y(h.y), r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);

    if (pose) {
      // 벽에 진 그림자, 그다음 몸
      ctx.save();
      ctx.translate(0.07 * s, 0.09 * s);
      drawClimber(pose, true);
      ctx.restore();
      drawClimber(pose, false);
    }

    function drawHold(h: Hold): void {
      const [rx, ry] = SIZE[h.kind];
      let color = h.color ?? DEFAULT_COLOR[h.kind];
      if (h.off) color = mix(color, C.wall, 0.55);
      const cx = X(h.x);
      const cy = Y(h.y);
      const pts: [number, number][] = [];
      const n = 10;
      let seed = (h.id * 9301 + 49297) % 233280;
      const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      const rot = rnd() * Math.PI;
      for (let i = 0; i < n; i += 1) {
        const a = (i / n) * Math.PI * 2;
        const k = 0.82 + rnd() * 0.3;
        const lx = Math.cos(a) * rx * k;
        const ly = Math.sin(a) * ry * k;
        pts.push([lx * Math.cos(rot * 0.3) - ly * Math.sin(rot * 0.3), lx * Math.sin(rot * 0.3) + ly * Math.cos(rot * 0.3)]);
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
      // 아래쪽 그늘, 위쪽 빛
      ctx.save();
      path(0, 0);
      ctx.clip();
      ctx.fillStyle = shade(color, -0.18);
      ctx.fillRect(cx - rx * s * 1.5, cy + ry * s * 0.15, rx * s * 3, ry * s * 2);
      ctx.restore();
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.beginPath();
      ctx.ellipse(cx - rx * s * 0.3, cy - ry * s * 0.35, rx * s * 0.32, ry * s * 0.22, -0.3, 0, Math.PI * 2);
      ctx.fill();
      // 볼트
      ctx.fillStyle = 'rgba(43,38,34,0.55)';
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1.2, 0.018 * s), 0, Math.PI * 2);
      ctx.fill();
      if (h.kind === 'top') {
        // 지금 화면과 같은 분홍 스티커(남색 테두리)
        const tw = 0.5 * s;
        const th = 0.24 * s;
        const tx = cx - tw / 2;
        const ty = cy + ry * s + 0.08 * s;
        ctx.fillStyle = '#ff4f9a';
        ctx.strokeStyle = '#241a3a';
        ctx.lineWidth = Math.max(2, 0.03 * s);
        ctx.beginPath();
        ctx.roundRect(tx, ty, tw, th, th / 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fff6e6';
        ctx.font = `${0.16 * s}px Jua, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText('TOP', cx, ty + th / 2 + 1);
        ctx.textAlign = 'left';
      }
    }

    function limb(a: Vec2, j: Vec2, b: Vec2, w1: number, w2: number, c1: string, c2: string): void {
      ctx.lineCap = 'round';
      ctx.strokeStyle = c1;
      ctx.lineWidth = w1 * s;
      ctx.beginPath();
      ctx.moveTo(X(a.x), Y(a.y));
      ctx.lineTo(X(j.x), Y(j.y));
      ctx.stroke();
      ctx.strokeStyle = c2;
      ctx.lineWidth = w2 * s;
      ctx.beginPath();
      ctx.moveTo(X(j.x), Y(j.y));
      ctx.lineTo(X(b.x), Y(b.y));
      ctx.stroke();
    }

    function drawClimber(p: Pose, ghost: boolean): void {
      const col = (c: string) => (ghost ? 'rgba(70,55,40,0.16)' : c);
      const b = p.body;
      const handMid = (p.handL.x + p.handR.x) / 2;
      const lean = fallen ? 0 : Math.max(-0.35, Math.min(0.35, (handMid - b.x) * 0.35));
      const up = { x: Math.sin(lean), y: Math.cos(lean) };
      const rt = { x: up.y, y: -up.x };
      const at = (u: number, r: number): Vec2 => ({ x: b.x + up.x * u + rt.x * r, y: b.y + up.y * u + rt.y * r });
      const neck = at(0.33, 0);
      const headC = at(0.47, 0);
      const sh = [at(0.27, -0.16), at(0.27, 0.16)];
      const hip = [at(-0.17, -0.09), at(-0.17, 0.09)];
      const hands = [p.handL, p.handR];

      // 다리(무릎은 바깥으로)
      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const foot = p.feet[i] ?? { x: hip[i].x + side * 0.18, y: hip[i].y - 0.72 };
        const knee = ik(hip[i], foot, 0.41, 0.41, side < 0 ? -1 : 1);
        limb(hip[i], knee, foot, 0.16, 0.13, col(C.pants), col(C.pantsDark));
        // 신발
        ctx.fillStyle = col(C.shoe);
        ctx.beginPath();
        ctx.ellipse(X(foot.x + side * 0.04), Y(foot.y), 0.1 * s, 0.055 * s, 0, 0, Math.PI * 2);
        ctx.fill();
        if (!ghost) {
          ctx.fillStyle = C.sole;
          ctx.fillRect(X(foot.x + side * 0.04) - 0.09 * s, Y(foot.y) + 0.03 * s, 0.18 * s, 0.025 * s);
        }
      }
      // 몸통(엉덩이 → 어깨)
      ctx.fillStyle = col(C.pants);
      ctx.beginPath();
      ctx.ellipse(X(at(-0.15, 0).x), Y(at(-0.15, 0).y), 0.16 * s, 0.12 * s, -lean, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = col(C.shirt);
      ctx.beginPath();
      const t = [at(0.3, -0.19), at(0.3, 0.19), at(-0.1, 0.15), at(-0.12, 0), at(-0.1, -0.15)];
      ctx.moveTo(X(t[0].x), Y(t[0].y));
      ctx.quadraticCurveTo(X(at(0.36, 0).x), Y(at(0.36, 0).y), X(t[1].x), Y(t[1].y));
      ctx.lineTo(X(t[2].x), Y(t[2].y));
      ctx.quadraticCurveTo(X(t[3].x), Y(t[3].y - 0.04), X(t[4].x), Y(t[4].y));
      ctx.closePath();
      ctx.fill();
      if (!ghost) {
        // 분필 주머니
        ctx.fillStyle = C.bag;
        const bag = at(-0.14, 0.17);
        ctx.beginPath();
        ctx.ellipse(X(bag.x), Y(bag.y), 0.06 * s, 0.075 * s, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // 팔(팔꿈치는 바깥 아래로)
      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const elbow = ik(sh[i], hands[i], 0.36, 0.36, side < 0 ? 1 : -1);
        limb(sh[i], elbow, hands[i], 0.12, 0.095, col(C.shirtDark), col(C.skin));
        ctx.fillStyle = col(C.chalk);
        ctx.beginPath();
        ctx.arc(X(hands[i].x), Y(hands[i].y), 0.06 * s, 0, Math.PI * 2);
        ctx.fill();
      }
      // 목·머리(뒤통수가 보임: 벽을 보고 있으니 얼굴 없음)
      ctx.strokeStyle = col(C.skinDark);
      ctx.lineWidth = 0.08 * s;
      ctx.beginPath();
      ctx.moveTo(X(at(0.26, 0).x), Y(at(0.26, 0).y));
      ctx.lineTo(X(neck.x), Y(neck.y));
      ctx.stroke();
      ctx.fillStyle = col(C.skin);
      ctx.beginPath();
      ctx.ellipse(X(headC.x), Y(headC.y), 0.115 * s, 0.13 * s, -lean, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = col(C.hair);
      ctx.beginPath();
      ctx.ellipse(X(headC.x), Y(headC.y + 0.02), 0.118 * s, 0.12 * s, -lean, Math.PI * 0.95, Math.PI * 2.05);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(X(headC.x), Y(headC.y + 0.01), 0.112 * s, 0.1 * s, -lean, 0, Math.PI * 2);
      ctx.fill();
    }
  };
}
