import type { Pose } from '../logic/climb';
import type { Hold } from '../logic/wall';
import { WALL } from '../config';
import type { Climber } from './Climber';
import type { World } from './World';
import { Figure2D } from './figure2d';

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

  const figure = new Figure2D();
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
      ctx.save();
      ctx.translate(o.x, o.y);
      ctx.scale(s, -s);
      figure.draw(ctx, pose, fallen);
      ctx.restore();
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

  };
}
