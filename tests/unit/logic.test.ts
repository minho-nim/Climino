import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JUMP, REACH, ROUTE, WALL, GRAVITY } from '../../src/config.ts';
import { JumpMode, ReachMode, SwingMode, EMPTY_INPUT } from '../../src/logic/modes.ts';
import { loadBests, saveBest } from '../../src/logic/records.ts';
import { decodeRoute, encodeRoute, markTop, readRouteFromHash, routeLink, type Route } from '../../src/logic/route.ts';
import { EndlessWall, type Hold } from '../../src/logic/wall.ts';
import { DT, playEndless, playRoute } from './bots.ts';

test('수치 표: 엮인 값이 서로 맞다', () => {
  const gapMax = WALL.spineGapMax + WALL.spineGapGrowth;
  assert.ok(Math.hypot(WALL.spineShiftMax, gapMax) < REACH.reach, '등뼈 최대 간격이 손 닿는 거리 안');
  assert.ok((JUMP.bounceSpeed ** 2) / (2 * GRAVITY) > gapMax * 2, '점프 높이가 등뼈 최대 간격의 두 배보다 큼');
  assert.ok(REACH.restSpread > WALL.spineGapMin, '쉴 곳이 생기는 높이 차');
});

test('벽: 같은 시드는 같은 벽, 등뼈 길은 늘 손이 닿는다', () => {
  for (const seed of [1, 2, 3, 42, 999]) {
    const a = new EndlessWall(seed);
    const b = new EndlessWall(seed);
    a.ensureUpTo(200);
    b.ensureUpTo(200);
    assert.deepEqual(a.holds, b.holds);
    const spine = a.holds.filter((h) => h.spine).sort((p, q) => p.y - q.y);
    for (let i = 1; i < spine.length; i += 1) {
      const d = Math.hypot(spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y);
      assert.ok(d <= REACH.reach, `시드 ${seed} 등뼈 ${i}: ${d.toFixed(2)}m`);
    }
    for (const h of a.holds) assert.ok(Math.abs(h.x) <= WALL.halfWidth, '벽 안');
  }
});

test('벽: 지나간 홀드는 지워진다', () => {
  const w = new EndlessWall(5);
  w.ensureUpTo(60);
  const dropped = w.dropBelow(30);
  assert.ok(dropped.length > 0);
  assert.ok(w.holds.every((h) => h.y >= 30));
});

test('잡기: 닿는 홀드는 잡고, 너무 먼 홀드는 못 잡는다', () => {
  const holds: Hold[] = [
    { id: 0, x: 0, y: 1, kind: 'jug' },
    { id: 1, x: 0.4, y: 1.1, kind: 'jug' },
    { id: 2, x: 0.3, y: 2.2, kind: 'crimp' },
    { id: 3, x: 0, y: 3.2, kind: 'jug' },
    { id: 4, x: 0, y: 9, kind: 'top' },
  ];
  const m = new ReachMode(() => holds);
  assert.deepEqual(m.update(DT, { ...EMPTY_INPUT, tapHold: holds[4] }), ['tooFar']);
  const ev = m.update(DT, { ...EMPTY_INPUT, tapHold: holds[2] });
  assert.ok(ev.includes('grab'));
  assert.ok(m.height > 1);
  assert.ok(m.stamina < REACH.staminaMax);
});

test('잡기: 매달려만 있으면 힘이 빠져 떨어진다', () => {
  const holds: Hold[] = [
    { id: 0, x: 0, y: 1, kind: 'crimp' },
    { id: 1, x: 0.4, y: 1.1, kind: 'crimp' },
  ];
  const m = new ReachMode(() => holds);
  let t = 0;
  while (m.status === 'climbing' && t < 60) {
    m.update(DT, EMPTY_INPUT);
    t += DT;
  }
  assert.equal(m.status, 'fallen');
  assert.equal(m.failReason, 'stamina');
  // 100 / (5 + 4*2) = 7.7초
  assert.ok(t > 7 && t < 8.5, `${t}`);
});

test('흔들기: 가만히 매달려 있으면 악력이 다해 떨어진다', () => {
  const holds: Hold[] = [{ id: 0, x: 0, y: 1.5, kind: 'jug' }, { id: 1, x: 3, y: 9, kind: 'top' }];
  const m = new SwingMode(() => holds);
  let t = 0;
  while (m.status === 'climbing' && t < 20) {
    m.update(DT, EMPTY_INPUT);
    t += DT;
  }
  assert.equal(m.status, 'fallen');
  assert.equal(m.failReason, 'grip');
});

test('점프: 발판을 놓치면 떨어지고, 작은 홀드는 부서진다', () => {
  const holds: Hold[] = [
    { id: 0, x: 0, y: 2, kind: 'crimp' },
    { id: 1, x: 0, y: 4, kind: 'jug' },
    { id: 2, x: 0, y: 6, kind: 'jug' },
  ];
  const m = new JumpMode(() => holds);
  let t = 0;
  const events = new Set<string>();
  while (t < 3) {
    for (const e of m.update(DT, EMPTY_INPUT)) events.add(e);
    t += DT;
  }
  assert.ok(events.has('crumble'));
  assert.ok(m.height >= 4);
  // 오른쪽으로 계속 가면 발판을 놓친다
  while (m.status === 'climbing' && t < 20) {
    m.update(DT, { ...EMPTY_INPUT, right: true });
    t += DT;
  }
  assert.equal(m.status, 'fallen');
});

test('봇: 세 모드 모두 끝없는 벽을 오를 수 있다(시드 3개, 60초)', () => {
  for (const seed of [1, 2, 3]) {
    for (const kind of ['reach', 'swing', 'jump'] as const) {
      const r = playEndless(kind, seed, 60);
      assert.ok(r.height >= 20, `${kind} 시드 ${seed}: ${r.height.toFixed(1)}m ${r.failReason}`);
    }
  }
});

test('루트: 봇이 세 모드로 꼭대기까지 오른다', () => {
  const w = new EndlessWall(11);
  w.ensureUpTo(12);
  const holds = markTop(w.holds.filter((h) => h.y <= 10).map((h, i) => ({ ...h, id: i, spine: undefined })));
  for (const Mode of [ReachMode, SwingMode, JumpMode]) {
    const m = new Mode(() => holds);
    const r = playRoute(m, () => holds, 120);
    assert.equal(r.status, 'topped', `${m.id}: ${JSON.stringify(r)}`);
  }
});

test('루트 링크: 담고 다시 읽으면 같다', () => {
  const route: Route = {
    mode: 'swing',
    creatorMs: 23456,
    holds: markTop([
      { id: 0, x: -1.2, y: 1, kind: 'jug' },
      { id: 1, x: 0.5, y: 2.3, kind: 'crimp' },
      { id: 2, x: 1.1, y: 4.7, kind: 'jug' },
    ]),
  };
  const link = routeLink(route, 'https://example.test/climino/#old');
  assert.ok(link.startsWith('https://example.test/climino/#r='));
  const back = readRouteFromHash(link.slice(link.indexOf('#')));
  assert.ok(back);
  assert.equal(back.mode, 'swing');
  assert.equal(back.creatorMs, 23456);
  assert.deepEqual(back.holds.map((h) => [h.x, h.y, h.kind]), [[-1.2, 1, 'jug'], [0.5, 2.3, 'crimp'], [1.1, 4.7, 'top']]);
  assert.equal(readRouteFromHash('#about'), undefined);
});

test('루트 링크: 깨지거나 이상한 데이터는 거부한다', () => {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const ok = { v: 1, m: 'reach', t: 1000, h: [[0, 10, 0], [5, 30, 2]] };
  assert.ok(decodeRoute(enc(ok)));
  const bad: unknown[] = [
    { ...ok, v: 2 },
    { ...ok, m: 'fly' },
    { ...ok, t: -1 },
    { ...ok, t: ROUTE.maxTimeMs + 1 },
    { ...ok, h: [[0, 10, 0]] },
    { ...ok, h: Array.from({ length: ROUTE.maxHolds + 1 }, (_, i) => [0, 10 + i, 0]) },
    { ...ok, h: [[0, 10, 0], [999, 30, 0]] },
    { ...ok, h: [[0, 10, 0], [0, 30, 7]] },
    { ...ok, h: [[0, 10, 0], [0.5, 30, 0]] },
    { ...ok, h: [[0, 10, 0], ['<img>', 30, 0]] },
    { ...ok, h: [[0, 10, 0], [0, ROUTE.maxHeight * 10 + 1, 0]] },
  ];
  for (const b of bad) assert.equal(decodeRoute(enc(b)), null, JSON.stringify(b).slice(0, 80));
  assert.equal(decodeRoute('not base64 !!'), null);
  assert.equal(decodeRoute('x'.repeat(5000)), null);
  assert.equal(decodeRoute(Buffer.from('{oops').toString('base64url')), null);
  assert.equal(encodeRoute(decodeRoute(enc(ok))!), enc(ok));
});

test('기록: 깨진 저장은 0부터, 새 기록만 저장', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  store.set('climino.best.v1', '{broken');
  const bests = loadBests(storage);
  assert.deepEqual(bests, { reach: 0, swing: 0, jump: 0 });
  assert.equal(saveBest(storage, bests, 'jump', 12.34), true);
  assert.equal(saveBest(storage, bests, 'jump', 10), false);
  assert.deepEqual(loadBests(storage), { reach: 0, swing: 0, jump: 12.3 });
  store.set('climino.best.v1', JSON.stringify({ reach: 'a', swing: -3, jump: 5 }));
  assert.deepEqual(loadBests(storage), { reach: 0, swing: 0, jump: 5 });
});
