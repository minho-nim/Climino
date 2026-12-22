import type { Pose, Vec2 } from '../logic/climb';

/**
 * 2D 등반가(벽을 보고 있어 등이 보인다). 좌표는 벽 미터(y 위쪽).
 * 팔다리는 근육처럼 굵기가 변하는 마디로, 팔꿈치·무릎은 자연스러운 쪽(바깥·아래)으로 꺾고 앞 프레임과 이어지게 고른다.
 */
const P = {
  outline: 'rgba(43,34,30,0.92)',
  skin: '#dba47f',
  skinShade: '#bd8763',
  chalk: '#ece3d8',
  shirt: '#d8643c',
  shirtShade: '#ad4a2a',
  pants: '#3a4354',
  pantsShade: '#272d3a',
  shoe: '#e3be3f',
  shoeShade: '#b9952a',
  rand: '#2a2a2e',
  hair: '#2b221d',
  hairShine: '#4a3a30',
  bag: '#4c7b8c',
  harness: '#2e2e33',
};

type Mode = 'shadow' | 'outline' | 'fill';
const ARM = 0.66; // 어깨 → 손(잡은 곳)
const LEG = 0.84; // 엉덩이 → 발끝

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** 두 마디 관절 후보 둘(굽는 방향 둘). */
function ikCandidates(root: Vec2, end: Vec2, a: number, b: number): [Vec2, Vec2] {
  const d0 = sub(end, root);
  const d = Math.min(Math.max(len(d0), Math.abs(a - b) + 1e-3), a + b - 1e-3);
  const base = Math.atan2(d0.y, d0.x);
  const ang = Math.acos(Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d))));
  return [
    { x: root.x + Math.cos(base + ang) * a, y: root.y + Math.sin(base + ang) * a },
    { x: root.x + Math.cos(base - ang) * a, y: root.y + Math.sin(base - ang) * a },
  ];
}

/** 눌러 끌 수 있는 곳: 그린 자리(벽 미터) */
export interface LimbSpots {
  hands: [Vec2, Vec2];
  feet: [Vec2, Vec2];
  body: Vec2;
}

export class Figure2D {
  private prev: Record<string, Vec2> = {};
  /** 마지막으로 그린 손·발·몸통 자리(누르기 판정용) */
  spots: LimbSpots | null = null;

  private joint(key: string, root: Vec2, end: Vec2, a: number, b: number, side: number, outW: number, downW: number): Vec2 {
    const [j1, j2] = ikCandidates(root, end, a, b);
    const prev = this.prev[key];
    const score = (j: Vec2) =>
      (j.x - root.x) * side * outW - (j.y - (root.y + end.y) / 2) * downW - (prev ? len(sub(j, prev)) * 1.5 : 0);
    const j = score(j1) >= score(j2) ? j1 : j2;
    this.prev[key] = j;
    return j;
  }

  /** ctx는 미터 좌표(y 위쪽)로 맞춰 둔 상태로 부른다. */
  draw(ctx: CanvasRenderingContext2D, p: Pose, fallen: boolean, selected: string | null = null, time = 0): void {
    // 팔이 터질 듯하면 손이 떨린다
    const tremble = (i: number) => (p.pump > 0 && !p.airborne ? Math.sin(time * 47 + i * 2.1) * 0.012 * p.pump : 0);
    const hands = [
      { x: p.handL.x + tremble(0), y: p.handL.y + tremble(1) },
      { x: p.handR.x + tremble(2), y: p.handR.y + tremble(3) },
    ];
    const handMid = (p.handL.x + p.handR.x) / 2;
    const tilt = fallen ? 0 : -Math.max(-0.3, Math.min(0.3, (handMid - p.body.x) * 0.3));
    const up = { x: -Math.sin(tilt), y: Math.cos(tilt) };
    const rt = { x: up.y, y: -up.x };
    // 사람 팔 길이를 지킨다: 손이 너무 멀면 몸을 손 쪽으로 끌어 그린다(물리는 그대로)
    const b = { x: p.body.x, y: p.body.y };
    for (let k = 0; k < 3; k += 1) {
      for (let i = 0; i < 2; i += 1) {
        const sd = i === 0 ? -1 : 1;
        const shx = b.x + up.x * 0.27 + rt.x * 0.165 * sd;
        const shy = b.y + up.y * 0.27 + rt.y * 0.165 * sd;
        const dx = hands[i].x - shx;
        const dy = hands[i].y - shy;
        const d = Math.hypot(dx, dy);
        const ex = d - ARM;
        if (ex > 0) {
          b.x += (dx / d) * ex * 0.6;
          b.y += (dy / d) * ex * 0.6;
        }
      }
    }
    const at = (u: number, r: number): Vec2 => ({ x: b.x + up.x * u + rt.x * r, y: b.y + up.y * u + rt.y * r });

    // 골반: 높은 발 쪽으로 기운다
    const pelvisC = at(-0.12, 0);
    const fy = [p.feet[0]?.y ?? b.y - 0.9, p.feet[1]?.y ?? b.y - 0.9];
    const pelvisTilt = tilt + Math.max(-0.28, Math.min(0.28, (fy[1] - fy[0]) * 0.35));
    const pr = { x: Math.cos(pelvisTilt), y: Math.sin(pelvisTilt) };
    const hips = [-1, 1].map((sd) => ({ x: pelvisC.x + pr.x * 0.1 * sd - pr.y * -0.06, y: pelvisC.y + pr.y * 0.1 * sd + pr.x * -0.06 }));
    const shoulders = [at(0.27, -0.165), at(0.27, 0.165)];

    // 관절 위치(한 번만 계산해서 그림자·윤곽·채움이 같이 쓴다)
    const feet: Vec2[] = [];
    const knees: Vec2[] = [];
    const elbows: Vec2[] = [];
    const smears: boolean[] = [];
    for (let i = 0; i < 2; i += 1) {
      const sd = i === 0 ? -1 : 1;
      const mode = p.footMode[i];
      // 홀드 없는 발: 늘어뜨림 · 옆으로 뻗어 균형(플래깅) · 벽을 밀어 디딤(스미어)
      const free =
        mode === 'flag'
          ? { x: hips[i].x + sd * 0.56, y: hips[i].y - 0.5 }
          : mode === 'smear'
            ? (p.smear?.[i] ?? { x: hips[i].x + sd * 0.24, y: hips[i].y - 0.62 })
            : { x: hips[i].x + sd * 0.16, y: hips[i].y - 0.74 };
      let foot = p.feet[i] ?? free;
      const other = p.feet[1 - i];
      // 두 발이 한 홀드에 있으면 홀드 쪽 발만 딛고, 반대 발은 옆 벽을 밀어 디딘다(스미어)
      let smear = mode === 'smear' && !p.feet[i];
      if (p.feet[i] && other && Math.hypot(other.x - foot.x, other.y - foot.y) < 0.2) {
        const holdSide = foot.x < pelvisC.x ? -1 : 1;
        if (sd !== holdSide) {
          foot = { x: hips[i].x + sd * 0.3, y: Math.max(foot.y + 0.12, hips[i].y - 0.7) };
          smear = true;
        }
      }
      smears.push(smear);
      // 다리보다 멀면 발끝을 뻗은 곳까지만
      const fd = sub(foot, hips[i]);
      const fl = len(fd);
      if (fl > LEG) foot = { x: hips[i].x + (fd.x / fl) * LEG, y: hips[i].y + (fd.y / fl) * LEG };
      feet.push(foot);
      knees.push(this.joint(`k${i}`, hips[i], foot, 0.43, 0.41, sd, 1.3, 0.1));
      elbows.push(this.joint(`e${i}`, shoulders[i], hands[i], 0.33, 0.31, sd, 0.9, 0.7));
    }

    for (const mode of ['shadow', 'outline', 'fill'] as Mode[]) {
      ctx.save();
      if (mode === 'shadow') ctx.translate(0.06, -0.08);
      const g = mode === 'outline' ? 0.016 : 0;
      const col = (c: string, shade?: string) => (mode === 'shadow' ? '#dcd0bd' : mode === 'outline' ? P.outline : shade ?? c);
      const fill = mode === 'fill';

      /** 굵기가 변하는 마디: 점마다 반지름. */
      const seg = (pts: Vec2[], rs: number[], c: string, cs: string) => {
        for (let i = 0; i < pts.length - 1; i += 1) {
          const a = pts[i];
          const e = pts[i + 1];
          const d = sub(e, a);
          const l = len(d) || 1;
          let n = { x: -d.y / l, y: d.x / l };
          if (n.x - n.y < 0) n = { x: -n.x, y: -n.y }; // n은 오른쪽 아래(그늘 쪽)
          const ra = rs[i] + g;
          const rb = rs[i + 1] + g;
          if (fill) {
            const m = lerp(a, e, 0.5);
            const r = (ra + rb) / 2;
            const gr = ctx.createLinearGradient(m.x - n.x * r, m.y - n.y * r, m.x + n.x * r, m.y + n.y * r);
            gr.addColorStop(0, c);
            gr.addColorStop(0.55, c);
            gr.addColorStop(1, cs);
            ctx.fillStyle = gr;
          } else ctx.fillStyle = col(c);
          ctx.beginPath();
          ctx.moveTo(a.x + n.x * ra, a.y + n.y * ra);
          ctx.lineTo(e.x + n.x * rb, e.y + n.y * rb);
          ctx.lineTo(e.x - n.x * rb, e.y - n.y * rb);
          ctx.lineTo(a.x - n.x * ra, a.y - n.y * ra);
          ctx.closePath();
          ctx.fill();
          ctx.beginPath();
          ctx.arc(a.x, a.y, ra, 0, Math.PI * 2);
          ctx.arc(e.x, e.y, rb, 0, Math.PI * 2);
          ctx.fill();
        }
      };
      const ell = (c: Vec2, rx: number, ry: number, rot: number, color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(c.x, c.y, rx + g, ry + g, rot, 0, Math.PI * 2);
        ctx.fill();
      };
      const poly = (pts: Vec2[], color: string | CanvasGradient) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) {
          const cur = pts[i];
          const nxt = pts[(i + 1) % pts.length];
          ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + nxt.x) / 2, (cur.y + nxt.y) / 2);
        }
        ctx.closePath();
        ctx.fill();
        if (g > 0) {
          ctx.lineWidth = g * 2;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = color as string;
          ctx.stroke();
        }
      };
      const sideGrad = (c: string, cs: string, center: Vec2, w: number) => {
        if (!fill) return col(c);
        const gr = ctx.createLinearGradient(center.x - w, center.y + w * 0.3, center.x + w, center.y - w * 0.3);
        gr.addColorStop(0, c);
        gr.addColorStop(0.5, c);
        gr.addColorStop(1, cs);
        return gr;
      };

      // 다리: 허벅지(굵다가 무릎에서 가늘게) → 종아리(알이 있고 발목에서 가늘게)
      for (let i = 0; i < 2; i += 1) {
        const sd = i === 0 ? -1 : 1;
        const calfMid = lerp(knees[i], feet[i], 0.35);
        const ankle =
          p.footMode[i] === 'heel' && p.feet[i]
            ? { x: feet[i].x + sd * 0.02, y: feet[i].y + 0.06 }
            : { x: feet[i].x - sd * (p.feet[i] || smears[i] ? 0.1 : 0.02), y: feet[i].y + (p.feet[i] || smears[i] ? 0.08 : 0.12) };
        seg([hips[i], lerp(hips[i], knees[i], 0.5), knees[i]], [0.085, 0.072, 0.058], col(P.pants), col(P.pantsShade));
        seg([knees[i], calfMid, ankle], [0.056, 0.06, 0.04], col(P.pants), col(P.pantsShade));
        // 클라이밍화: 발끝을 홀드에 얹고 발등이 바깥 아래로(늘어뜨리면 발끝이 아래로)
        const hanging = !p.feet[i] && !smears[i];
        const heelHook = p.footMode[i] === 'heel' && !!p.feet[i];
        const flag = p.footMode[i] === 'flag' && !p.feet[i];
        // 뒤꿈치 걸기: 뒤꿈치가 홀드에, 발끝은 바깥 위로. 플래깅: 발끝을 옆으로 쭉
        const toe = heelHook ? { x: feet[i].x + sd * 0.13, y: feet[i].y + 0.07 } : flag ? { x: feet[i].x + sd * 0.06, y: feet[i].y - 0.03 } : feet[i];
        const back = heelHook ? { x: -sd * 0.13, y: -0.07 } : flag ? { x: -sd * 0.12, y: 0.04 } : hanging ? { x: -sd * 0.03, y: 0.15 } : { x: -sd * 0.12, y: 0.07 };
        const heel = { x: toe.x + back.x, y: toe.y + back.y };
        seg([heel, lerp(heel, toe, 0.6), toe], [0.04, 0.042, 0.03], col(P.shoe), col(P.shoeShade));
        if (fill && smears[i] && !p.feet[i]) {
          // 벽을 미는 발: 앞꿈치 고무가 벽에 눌린 자국(발이 벽에 붙어 있음을 보이게)
          ctx.fillStyle = 'rgba(40,30,25,0.28)';
          ctx.beginPath();
          ctx.ellipse(toe.x - sd * 0.02, toe.y - 0.035, 0.05, 0.018, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        if (fill) {
          // 고무 밑창(아래 가장자리)
          ctx.strokeStyle = P.rand;
          ctx.lineWidth = 0.016;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(heel.x, heel.y - 0.034);
          ctx.quadraticCurveTo((heel.x + toe.x) / 2, Math.min(heel.y, toe.y) - 0.045, toe.x + sd * 0.012, toe.y - 0.02);
          ctx.stroke();
        }
      }

      // 골반·바지
      ell(pelvisC, 0.155, 0.11, pelvisTilt, fill ? P.pants : col(P.pants));
      // 몸통(등): 승모근 → 넓은 어깨 → 허리 → 셔츠 밑단
      const torso = [
        at(0.355, -0.05),
        at(0.34, -0.15),
        at(0.27, -0.215),
        at(0.12, -0.165),
        at(0.0, -0.14),
        at(-0.1, -0.155),
        at(-0.11, 0.155),
        at(0.0, 0.14),
        at(0.12, 0.165),
        at(0.27, 0.215),
        at(0.34, 0.15),
        at(0.355, 0.05),
      ];
      poly(torso, sideGrad(P.shirt, P.shirtShade, at(0.12, 0), 0.2));
      if (fill) {
        // 등뼈 주름·어깨뼈 그늘
        ctx.strokeStyle = 'rgba(120,45,20,0.35)';
        ctx.lineWidth = 0.012;
        ctx.lineCap = 'round';
        ctx.beginPath();
        const s0 = at(0.3, 0);
        const s1 = at(-0.02, 0);
        ctx.moveTo(s0.x, s0.y);
        ctx.lineTo(s1.x, s1.y);
        for (const sd of [-1, 1]) {
          const a0 = at(0.25, sd * 0.06);
          const a1 = at(0.17, sd * 0.11);
          ctx.moveTo(a0.x, a0.y);
          ctx.quadraticCurveTo(at(0.2, sd * 0.06).x, at(0.2, sd * 0.06).y, a1.x, a1.y);
        }
        ctx.stroke();
        // 하네스 허리띠·분필 주머니
        ctx.strokeStyle = P.harness;
        ctx.lineWidth = 0.035;
        ctx.beginPath();
        const w0 = at(-0.08, -0.15);
        const w1 = at(-0.08, 0.15);
        ctx.moveTo(w0.x, w0.y);
        ctx.quadraticCurveTo(at(-0.11, 0).x, at(-0.11, 0).y, w1.x, w1.y);
        ctx.stroke();
      }
      ell(at(-0.15, 0.02), 0.058, 0.068, tilt, fill ? P.bag : col(P.bag));

      // 목·머리(뒤통수: 머리카락, 귀, 목덜미)
      seg([at(0.3, 0), at(0.42, 0)], [0.048, 0.044], col(P.skin), col(P.skinShade));
      const headC = at(0.5, 0);
      for (const sd of [-1, 1]) ell(at(0.49, sd * 0.098), 0.02, 0.032, tilt, fill ? P.skinShade : col(P.skin));
      ell(headC, 0.098, 0.115, tilt, fill ? P.skin : col(P.skin));
      if (fill) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(headC.x, headC.y, 0.1, 0.117, tilt, 0, Math.PI * 2);
        ctx.clip();
        ctx.fillStyle = P.hair;
        const hb = at(0.43, 0);
        ctx.beginPath();
        ctx.ellipse(hb.x + up.x * 0.09, hb.y + up.y * 0.09, 0.12, 0.13, tilt, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = P.hairShine;
        const sh = at(0.56, -0.035);
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, 0.035, 0.018, tilt - 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 팔: 어깨 세모근 → 위팔 → 아래팔(굵은 쪽이 팔꿈치 아래) → 손목
      for (let i = 0; i < 2; i += 1) {
        const h = hands[i];
        seg([shoulders[i], lerp(shoulders[i], elbows[i], 0.45), elbows[i]], [0.064, 0.052, 0.042], col(P.skin), col(P.skinShade));
        const wrist = lerp(elbows[i], h, 0.86);
        seg([elbows[i], lerp(elbows[i], h, 0.3), wrist], [0.043, 0.047, 0.03], col(P.skin), col(P.skinShade));
        // 소매
        seg([shoulders[i], lerp(shoulders[i], elbows[i], 0.32)], [0.072, 0.06], col(P.shirt), col(P.shirtShade));
        // 손: 분필 묻은 손바닥이 홀드를 감싼다
        const fa = sub(h, elbows[i]);
        const rot = Math.atan2(fa.y, fa.x);
        ell(h, 0.05, 0.036, rot, fill ? P.chalk : col(P.chalk));
        if (fill) {
          ctx.strokeStyle = 'rgba(150,120,100,0.55)';
          ctx.lineWidth = 0.008;
          ctx.beginPath();
          ctx.ellipse(h.x, h.y, 0.036, 0.022, rot, -0.3, Math.PI * 0.9);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    if (!fallen) {
      // 손 털기: 흔드는 손 옆에 짧은 선
      ctx.strokeStyle = 'rgba(43,34,30,0.55)';
      ctx.lineWidth = 0.014;
      ctx.lineCap = 'round';
      for (let i = 0; i < 2; i += 1) {
        if (!p.shake[i]) continue;
        const h = hands[i];
        const sd = i === 0 ? -1 : 1;
        for (const k of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(h.x, h.y, 0.1, sd > 0 ? -0.6 * k : Math.PI + 0.6 * k, sd > 0 ? 0.1 * k : Math.PI - 0.1 * k, k < 0);
          ctx.stroke();
        }
      }
    }
    // 고른 팔다리·몸통 표시
    const spot = { handL: hands[0], handR: hands[1], footL: feet[0], footR: feet[1], body: at(0.05, 0) }[selected ?? ''];
    if (spot) {
      ctx.strokeStyle = '#ff4f9a';
      ctx.lineWidth = 0.03;
      ctx.beginPath();
      ctx.arc(spot.x, spot.y, selected === 'body' ? 0.3 : 0.13 + Math.sin(time * 8) * 0.01, 0, Math.PI * 2);
      ctx.stroke();
    }
    this.spots = { hands: [hands[0], hands[1]], feet: [feet[0], feet[1]], body: at(0.05, 0) };
  }
}
