import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GRADES, PHYS, ROUTE, WALL } from '../../src/config.ts';
import { Climb, reachDistance, type Cmd } from '../../src/logic/climb.ts';
import { buildGradeRoute } from '../../src/logic/grades.ts';
import { loadRecords, recordFall, recordSend, saveEndless, saveGradeTime } from '../../src/logic/records.ts';
import { decodeRoute, encodeRoute, markTop, readRouteFromHash, routeLink, type Route } from '../../src/logic/route.ts';
import { EndlessWall, type Hold } from '../../src/logic/wall.ts';
import { DT, playEndless, playGrade, playHolds } from './bots.ts';

/** 몸을 dt 단위로 seconds초 돌린다. 처음 한 번만 tap. 일어난 일을 모아 돌려준다. */
function run(c: Climb, seconds: number, tap: Hold | Cmd | null = null): string[] {
  const events: string[] = [];
  for (let t = 0; t < seconds; t += DT) {
    events.push(...c.update(DT, t === 0 ? tap : null));
  }
  return events;
}

const START: Hold[] = [
  { id: 0, x: -0.25, y: 2.2, kind: 'jug' },
  { id: 1, x: 0.3, y: 2.32, kind: 'jug' },
];

test('수치 표: 엮인 값이 서로 맞다', () => {
  // 손을 다 뻗은 두 팔 + 어깨 기울이기로 손 닿는 거리가 실제로 닿아야 한다
  assert.ok(PHYS.armLen * 2 + PHYS.stretch >= PHYS.staticReach, '두 팔로 손 닿는 거리를 채운다');
  assert.ok(PHYS.dynoReach > PHYS.staticReach, '뛰어 잡기가 더 멀다');
  // 다리 용수철이 튕기지 않는다(임계 감쇠 이상)
  assert.ok(PHYS.legDamp >= 2 * Math.sqrt(PHYS.legStiff) - 0.5);
  // 큰 홀드 두 손 + 발이면 쉴 수 있다: 최소 부담 0.3 / 2손 / 1.0 = 0.15 < 쉬기 기준
  assert.ok(PHYS.wallMinLoad / 2 / PHYS.capJug < PHYS.restEffort);
});

test('물리: 홀드를 놓치면 중력으로 떨어져 매트에 멈춘다', () => {
  const c = new Climb(() => START);
  // 손을 둘 다 빼고 떨어뜨린다(미끄러짐과 같은 상황)
  c.hands = [null, null];
  const events = run(c, 0.05);
  assert.ok(events.includes('fall'));
  assert.equal(c.status, 'fallen');
  const y0 = c.p.y;
  run(c, 0.2);
  // 0.2초 자유 낙하: ½·g·t² ≈ 0.2m 안팎(시작 속도 포함)
  assert.ok(y0 - c.p.y > 0.15, `${y0} → ${c.p.y}`);
  run(c, 3);
  assert.equal(c.p.y, PHYS.floorY);
  assert.equal(c.speed, 0);
});

test('물리: 팔로만 매달리면 그네처럼 흔들리고, 발을 디디면 금방 멈춘다', () => {
  const swingFrom = (holds: Hold[]): number => {
    const c = new Climb(() => holds);
    c.vel.x = 2; // 옆으로 밀기
    let maxSpeedLate = 0;
    for (let t = 0; t < 3; t += DT) {
      c.update(DT, null);
      if (t > 1.5) maxSpeedLate = Math.max(maxSpeedLate, c.speed);
    }
    return maxSpeedLate;
  };
  const noFeet = swingFrom(START);
  const withFeet = swingFrom([...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }]);
  assert.ok(noFeet > 0.3, `발 없이 1.5초 뒤에도 흔들림: ${noFeet.toFixed(2)}`);
  assert.ok(withFeet < noFeet / 2, `발이 흔들림을 잡는다: ${withFeet.toFixed(2)} < ${noFeet.toFixed(2)}`);
});

test('힘: 발을 디디고 큰 홀드면 쉬고, 작은 홀드에 팔로만 매달리면 금방 빠진다', () => {
  const rest = new Climb(() => [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }]);
  rest.stamina = 50;
  run(rest, 3);
  assert.ok(rest.resting, '쉬는 자세');
  assert.ok(rest.stamina > 60, `힘이 찬다: ${rest.stamina.toFixed(1)}`);
  // 화면에 보여 줄 까닭: 쉬는 중, 힘이 찬다
  assert.equal(rest.staminaWhy, 'rest');
  assert.ok(rest.staminaRate > 0);

  const crimps: Hold[] = [
    { id: 0, x: -0.25, y: 2.2, kind: 'crimp' },
    { id: 1, x: 0.3, y: 2.32, kind: 'crimp' },
  ];
  const hang = new Climb(() => crimps);
  run(hang, 0.5);
  assert.ok(hang.staminaWhy === 'noFeet' || hang.staminaWhy === 'crimp', hang.staminaWhy);
  assert.ok(hang.staminaRate < -4, `${hang.staminaRate}`);
  let t = 0.5;
  while (hang.status === 'climbing' && t < 60) {
    hang.update(DT, null);
    t += DT;
  }
  assert.equal(hang.status, 'fallen');
  // 작은 홀드 두 손, 발 없음: 손마다 부담 0.5/0.7 → 초당 8×2×0.71² ≈ 8 → 12초 남짓
  assert.ok(t > 6 && t < 20, `${t.toFixed(1)}초`);
});

test('잡기: 닿는 홀드는 몸을 끌어올려 잡고, 먼 홀드는 못 잡는다', () => {
  const holds: Hold[] = [
    ...START,
    { id: 2, x: 0.1, y: 3.4, kind: 'jug' },
    { id: 3, x: 0, y: 9, kind: 'top' },
    { id: 4, x: 1.0, y: 2.6, kind: 'jug', off: true },
    { id: 5, x: -0.6, y: 1.2, kind: 'foot' },
  ];
  const c = new Climb(() => holds);
  assert.deepEqual(run(c, 0.1, holds[3]), ['tooFar']);
  assert.deepEqual(run(c, 0.1, holds[4]), ['offRoute']);
  // 발 홀드는 손으로 못 잡는다. 그냥 누르면 발이 간다(엉덩이 높이라 뒤꿈치 걸기)
  assert.deepEqual(run(c, 0.1, { kind: 'hand', hold: holds[5] }), ['footOnly']);
  const step = run(c, 0.6, holds[5]);
  assert.ok(step.includes('step') || step.includes('heel'), step.join());
  assert.ok(c.feet.some((f) => f?.id === 5), '발이 홀드에');
  const y0 = c.p.y;
  const ev = run(c, 1.5, holds[2]);
  assert.ok(ev.includes('grab'), ev.join());
  assert.ok(c.hands.some((h) => h?.id === 2));
  assert.ok(c.p.y > y0 + 0.4, `몸이 따라 올라감: ${y0.toFixed(2)} → ${c.p.y.toFixed(2)}`);
  assert.ok(c.height > 1);
});

test('손 고르기: 어깨 폭만큼 바깥쪽 손이 더 멀리 닿는다', () => {
  const stay = { x: 0, y: 0 };
  const right = { x: 1.4, y: 0.6 };
  // 오른쪽 목표: 오른손(1)이 왼손(0)보다 0.6m 가깝게 잰다
  assert.ok(reachDistance(stay, right, 1) < reachDistance(stay, right, 0) - 0.5);
});

/** 뛰어 잡기: 뛰고 나서 꼭짓점(tApex)에서 offset초 뒤에 누른다 */
function dynoRun(c: Climb, target: Hold, offset: number, seconds = 2): string[] {
  const ev: string[] = [...c.update(DT, target)];
  let tapped = false;
  for (let t = 0; t < seconds; t += DT) {
    const f = c.flight;
    const tap = !tapped && f && f.t >= f.tApex + offset ? target : null;
    if (tap) tapped = true;
    ev.push(...c.update(DT, tap));
  }
  return ev;
}

test('뛰어 잡기: 꼭짓점에서 누르면 데드포인트로 잡고, 늦거나 지치면 떨어진다', () => {
  const holds: Hold[] = [...START, { id: 2, x: 0.2, y: 4.3, kind: 'jug' }];
  const fresh = new Climb(() => holds);
  const plan = fresh.plan(holds[2]);
  assert.ok(plan && !('deny' in plan) && plan.dyno, '뛰어 잡기 거리');
  const s0 = fresh.stamina;
  const ev = dynoRun(fresh, holds[2], 0);
  assert.ok(ev.includes('dyno') && ev.includes('deadpoint') && ev.includes('catch'), ev.join());
  assert.ok(fresh.hands.some((h) => h?.id === 2));
  assert.ok(fresh.stamina > s0 - 30, '데드포인트는 힘을 덜 쓴다');

  // 누르지 않으면 날아갔다가 떨어진다
  const lazy = new Climb(() => holds);
  const ev1 = dynoRun(lazy, holds[2], 99);
  assert.ok(ev1.includes('fall'), ev1.join());
  assert.equal(lazy.failReason, 'missed');

  const tired = new Climb(() => holds);
  tired.stamina = 25;
  const ev2 = dynoRun(tired, holds[2], -0.01);
  assert.ok(ev2.includes('dyno') && ev2.includes('fall'), ev2.join());
  assert.equal(tired.failReason, 'missed');
});

test('팔: 편 팔로 매달리면 굽힌 팔보다 덜 지친다', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }];
  const drain = (lift: number): number => {
    const c = new Climb(() => holds);
    run(c, 1.5);
    c.stamina = 60;
    const s0 = c.stamina;
    // 몸통을 끌어 올려 팔을 굽히고 버틴다(lift 0이면 그대로 편 팔)
    if (lift > 0) run(c, 0.01, { kind: 'body', at: { x: c.p.x, y: c.p.y + lift } });
    run(c, 3);
    return s0 - c.stamina;
  };
  const straight = drain(0);
  const bent = drain(0.35);
  assert.ok(bent > straight + 3, `굽힌 팔 ${bent.toFixed(1)} > 편 팔 ${straight.toFixed(1)}`);
});

test('털기: 한 손을 떼고 털면 힘이 찬다', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }];
  const c = new Climb(() => holds);
  c.stamina = 40;
  const ev = run(c, 0.05, { kind: 'limb', limb: 0, hold: null });
  assert.ok(ev.includes('shake'), ev.join());
  assert.equal(c.hands[0], null);
  assert.ok(c.pose.shake[0], '왼손을 턴다');
  run(c, 3);
  assert.equal(c.status, 'climbing');
  assert.ok(c.stamina > 45, `힘: ${c.stamina.toFixed(1)}`);
  assert.equal(c.staminaWhy, 'shake');
  // 다시 잡으면 털기가 끝난다
  run(c, 1, { kind: 'limb', limb: 0, hold: holds[0] });
  assert.equal(c.hands.map((h) => h?.id)[0], 0);
  assert.ok(!c.pose.shake[0]);
});

test('발: 홀드에 발을 디디면 손 부담이 줄고, 발을 떼면 다른 발은 옆으로 뻗는다(플래깅)', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }];
  const c = new Climb(() => holds);
  run(c, 1);
  const withFeet = c.effort[0] + c.effort[1];
  run(c, 0.05, { kind: 'limb', limb: 3, hold: null });
  run(c, 1);
  assert.equal(c.feet[1], null);
  assert.equal(c.pose.footMode[1], 'flag');
  run(c, 0.05, { kind: 'limb', limb: 2, hold: null });
  run(c, 1);
  assert.deepEqual(c.pose.footMode, ['smear', 'smear'], '발 홀드가 없으면 벽을 민다');
  const smear = c.effort[0] + c.effort[1];
  assert.ok(smear > withFeet, `발 홀드 ${withFeet.toFixed(2)} < 스미어 ${smear.toFixed(2)}`);
  // 다시 발을 올린다
  const ev = run(c, 1, { kind: 'limb', limb: 2, hold: holds[2] });
  assert.ok(ev.includes('step'), ev.join());
  assert.equal(c.feet[0]?.id, 2);
});

test('몸통: 끌면 무게중심이 그쪽으로 가고, 당겼다 놓으면 반대쪽으로 뛴다', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }, { id: 4, x: 0.5, y: 4.1, kind: 'jug' }];
  const c = new Climb(() => holds);
  run(c, 1);
  const x0 = c.p.x;
  run(c, 1, { kind: 'body', at: { x: x0 + 0.4, y: c.p.y } });
  assert.ok(c.p.x > x0 + 0.25, `${x0.toFixed(2)} → ${c.p.x.toFixed(2)}`);
  run(c, 0.5, { kind: 'body', at: null });
  // 아래로 당겼다 놓는다 → 위로 날아간다. 꼭짓점에서 누르면 잡는다
  const y0 = c.p.y;
  const ev: string[] = [...c.update(DT, { kind: 'sling', pull: { x: -0.1, y: -0.55 } })];
  assert.ok(ev.includes('dyno') && c.flight, ev.join());
  let peak = y0;
  for (let t = 0; t < 2 && c.flight; t += DT) {
    const f = c.flight;
    ev.push(...c.update(DT, f.t >= f.tApex ? holds[4] : null));
    peak = Math.max(peak, c.p.y);
  }
  assert.ok(peak > y0 + 0.5, `${y0.toFixed(2)} → ${peak.toFixed(2)}`);
  assert.ok(ev.includes('catch'), ev.join());
  assert.equal(c.status, 'climbing');
});

test('직접 조종: 빈손을 끌면 따라가다 홀드에 닿으면 잡고, 두 손을 다 놓으면 떨어진다', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }, { id: 4, x: 0.45, y: 2.95, kind: 'jug' }];
  const c = new Climb(() => holds);
  run(c, 1);
  // 오른손을 떼고 새 홀드 쪽으로 끈다
  const ev = run(c, 1, { kind: 'reach', hand: 1, at: { x: 0.45, y: 2.95 } });
  assert.ok(ev.includes('grab'), ev.join());
  assert.equal(c.hands.map((h) => h?.id)[1], 4);
  // 왼손을 놓으면 털며 쉬고, 오른손까지 놓으면 떨어진다
  const ev2 = run(c, 0.2, { kind: 'let', hand: 0 });
  assert.ok(ev2.includes('shake'), ev2.join());
  const ev3 = run(c, 0.2, { kind: 'let', hand: 1 });
  assert.ok(ev3.includes('fall'), ev3.join());
  assert.equal(c.failReason, 'letGo');
});

test('놓은 홀드도 잠깐 뒤 다시 뻗으면 다시 잡는다', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }];
  const c = new Climb(() => holds);
  run(c, 1);
  const held = c.hands[1]!;
  // 오른손을 떼서 홀드 바로 옆으로 조금만 옮겼다가, 다시 그 홀드로 뻗는다
  run(c, 0.2, { kind: 'reach', hand: 1, at: { x: held.x + 0.1, y: held.y } });
  assert.equal(c.hands[1], null);
  const ev = run(c, 1, { kind: 'reach', hand: 1, at: { x: held.x, y: held.y } });
  assert.ok(ev.includes('grab'), ev.join());
  assert.equal(c.hands.map((h) => h?.id)[1], held.id);
});

test('합손: 다른 손이 잡은 홀드로 손을 뻗으면 두 손으로 같이 잡고, 기본 모드(발 자동)에서도 된다', () => {
  for (const autoFeet of [false, true]) {
    const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }, { id: 4, x: 0.3, y: 2.85, kind: 'jug' }];
    const c = new Climb(() => holds, { autoFeet });
    run(c, 1);
    run(c, 1.2, { kind: 'reach', hand: 1, at: { x: 0.3, y: 2.85 } });
    assert.equal(c.hands.map((h) => h?.id)[1], 4);
    run(c, 0.5);
    const ev = run(c, 1.5, { kind: 'reach', hand: 0, at: { x: 0.3, y: 2.85 } });
    assert.ok(ev.includes('match'), `${autoFeet}: ${ev.join()}`);
    assert.deepEqual(c.hands.map((h) => h?.id), [4, 4]);
    assert.equal(c.status, 'climbing');
  }
});

test('직접 조종: 몸을 끌어올리다 두 손을 놓으면 튀어 오르고, 꼭짓점에서 손을 뻗어 잡는다', () => {
  const holds: Hold[] = [...START, { id: 2, x: -0.15, y: 0.6, kind: 'foot' }, { id: 3, x: 0.35, y: 0.65, kind: 'foot' }, { id: 4, x: 0.1, y: 3.25, kind: 'jug' }];
  const c = new Climb(() => holds);
  run(c, 1);
  const y0 = c.p.y;
  run(c, 0.25, { kind: 'body', at: { x: c.p.x, y: c.p.y + 0.8 } });
  const ev: string[] = [];
  ev.push(...c.update(DT, { kind: 'let', hand: 0 }));
  ev.push(...c.update(DT, { kind: 'let', hand: 1 }));
  assert.ok(ev.includes('pop') && c.flight, ev.join());
  // 꼭짓점 즈음 손을 홀드로 뻗는다
  for (let t = 0; t < 1.5 && c.status === 'climbing'; t += DT) {
    const f = c.flight;
    ev.push(...c.update(DT, f && f.t >= f.tApex - 0.12 && !c.aim[1] ? { kind: 'reach', hand: 1, at: { x: 0.1, y: 3.25 } } : null));
  }
  assert.ok(ev.includes('catch'), ev.join());
  assert.equal(c.status, 'climbing');
  assert.ok(c.p.y > y0, `${y0.toFixed(2)} → ${c.p.y.toFixed(2)}`);
});

test('완등: 꼭대기는 두 손으로 잡아야 한다', () => {
  const holds: Hold[] = [...START, { id: 2, x: 0.3, y: 3.3, kind: 'top' }];
  const c = new Climb(() => holds);
  const ev = run(c, 1.5, holds[2]);
  assert.ok(ev.includes('needMatch'), ev.join());
  assert.equal(c.status, 'climbing');
  const ev2 = run(c, 1.5, holds[2]);
  assert.ok(ev2.includes('top'), ev2.join());
  assert.equal(c.status, 'topped');
});

test('무한 벽: 같은 시드는 같은 벽, 등뼈 길은 어느 손으로도 닿는다', () => {
  for (const seed of [1, 2, 3, 42, 999]) {
    const a = new EndlessWall(seed);
    const b = new EndlessWall(seed);
    a.ensureUpTo(200);
    b.ensureUpTo(200);
    assert.deepEqual(a.holds, b.holds);
    const spine = a.holds.filter((h) => h.spine).sort((p, q) => p.y - q.y);
    for (let i = 1; i < spine.length; i += 1) {
      const worst = Math.max(reachDistance(spine[i - 1], spine[i], 0), reachDistance(spine[i - 1], spine[i], 1));
      assert.ok(worst <= PHYS.staticReach, `시드 ${seed} 등뼈 ${i}: ${worst.toFixed(2)}m`);
    }
    for (const h of a.holds) assert.ok(Math.abs(h.x) <= WALL.halfWidth, '벽 안');
    assert.ok(a.holds.some((h) => h.kind === 'foot'), '발 홀드가 있다');
  }
});

test('무한 벽: 지나간 홀드는 지워진다', () => {
  const w = new EndlessWall(5);
  w.ensureUpTo(60);
  const dropped = w.dropBelow(30);
  assert.ok(dropped.length > 0);
  assert.ok(w.holds.every((h) => h.y >= 30));
});

test('도전 루트: 색깔 난이도가 실제 클라이밍장처럼 갈수록 어렵다', () => {
  let prevCrimps = -1;
  for (const g of GRADES) {
    const holds = buildGradeRoute(g);
    assert.deepEqual(holds, buildGradeRoute(g), `${g.name} 늘 같은 루트`);
    const mine = holds.filter((h) => !h.off);
    assert.equal(mine.filter((h) => h.kind === 'top').length, 1, `${g.name} 꼭대기 하나`);
    assert.ok(mine.every((h) => h.color === g.color), '루트 홀드는 루트 색');
    assert.ok(holds.filter((h) => h.off).every((h) => h.color !== g.color), '다른 문제 홀드는 다른 색');
    const crimps = mine.filter((h) => h.kind === 'crimp').length / mine.filter((h) => h.kind !== 'foot').length;
    assert.ok(crimps >= prevCrimps - 0.12, `${g.name} 작은 홀드 비율 ${crimps.toFixed(2)}`);
    prevCrimps = crimps;
  }
});

test('봇: 도전 루트 8개를 모두 완등하고, 어려울수록 오래 걸린다', () => {
  const times = GRADES.map((g) => {
    const r = playGrade(g, 180);
    assert.equal(r.status, 'topped', `${g.name} ${g.v}: ${JSON.stringify(r)}`);
    return r.seconds;
  });
  const easy = (times[0] + times[1] + times[2]) / 3;
  const hard = (times[5] + times[6] + times[7]) / 3;
  assert.ok(hard > easy * 1.5, `쉬운 3개 평균 ${easy.toFixed(1)}초, 어려운 3개 ${hard.toFixed(1)}초`);
});

test('봇: 무한 벽을 오르다 높아지면 결국 떨어진다(시드 4개)', () => {
  for (const seed of [1, 3, 4, 10]) {
    const r = playEndless(seed, 600);
    assert.ok(r.height >= 10, `시드 ${seed}: ${r.height.toFixed(1)}m ${r.failReason}`);
    assert.equal(r.status, 'fallen', `시드 ${seed}는 끝없이 오르지 못한다`);
  }
});

test('봇: 만든 루트(무한 벽 아래쪽)를 꼭대기까지 오른다', () => {
  const w = new EndlessWall(11);
  w.ensureUpTo(12);
  const holds = markTop(w.holds.filter((h) => h.y <= 8).map((h, i) => ({ ...h, id: i, spine: undefined })));
  const r = playHolds(holds, 120);
  assert.equal(r.status, 'topped', JSON.stringify(r));
});

test('루트 링크: 담고 다시 읽으면 같다', () => {
  const route: Route = {
    creatorMs: 23456,
    holds: markTop([
      { id: 0, x: -1.2, y: 1, kind: 'jug' },
      { id: 1, x: 0.5, y: 2.3, kind: 'crimp' },
      { id: 2, x: 0.2, y: 0.6, kind: 'foot' },
      { id: 3, x: 1.1, y: 4.7, kind: 'jug' },
    ]),
  };
  const link = routeLink(route, 'https://example.test/climino/#old');
  assert.ok(link.startsWith('https://example.test/climino/#r='));
  const back = readRouteFromHash(link.slice(link.indexOf('#')));
  assert.ok(back);
  assert.equal(back.creatorMs, 23456);
  assert.deepEqual(back.holds.map((h) => [h.x, h.y, h.kind]), [[-1.2, 1, 'jug'], [0.5, 2.3, 'crimp'], [0.2, 0.6, 'foot'], [1.1, 4.7, 'top']]);
  assert.equal(readRouteFromHash('#about'), undefined);
});

test('루트 링크: 깨지거나 이상한 데이터는 거부하고, 예전(v1) 링크는 읽는다', () => {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const ok = { v: 2, t: 1000, h: [[0, 10, 0], [5, 30, 2]] };
  assert.ok(decodeRoute(enc(ok)));
  assert.ok(decodeRoute(enc({ v: 1, m: 'swing', t: 1000, h: [[0, 10, 0], [5, 30, 2]] })), 'v1 링크');
  const bad: unknown[] = [
    { ...ok, v: 3 },
    { ...ok, m: 'reach' },
    { v: 1, m: 'fly', t: 1000, h: ok.h },
    { ...ok, t: -1 },
    { ...ok, t: ROUTE.maxTimeMs + 1 },
    { ...ok, h: [[0, 10, 0]] },
    { ...ok, h: [[0, 10, 3], [5, 30, 3]] },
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

test('기록: 깨진 저장은 처음부터, 무한은 높이·도전은 빠른 시간만 저장', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  store.set('climino.best.v2', '{broken');
  const rec = loadRecords(storage);
  assert.deepEqual(rec, { endless: 0, grades: {}, tries: {}, sends: {} });
  assert.equal(saveEndless(storage, rec, 12.34), true);
  assert.equal(saveEndless(storage, rec, 10), false);
  assert.equal(saveGradeTime(storage, rec, 'white', 20000), true);
  assert.equal(saveGradeTime(storage, rec, 'white', 25000), false);
  assert.equal(saveGradeTime(storage, rec, 'white', 18000), true);
  assert.equal(saveGradeTime(storage, rec, 'nope', 1000), false);
  assert.deepEqual(loadRecords(storage), { endless: 12.3, grades: { white: 18000 }, tries: {}, sends: {} });
  store.set('climino.best.v2', JSON.stringify({ endless: 'a', grades: { white: -3, black: 5000, evil: 1 } }));
  assert.deepEqual(loadRecords(storage), { endless: 0, grades: { black: 5000 }, tries: {}, sends: {} });
  // 예전 기록: 홀드 잡기 높이를 무한 모드로 옮긴다
  store.clear();
  store.set('climino.best.v1', JSON.stringify({ reach: 33.3, swing: 500, jump: 900 }));
  assert.deepEqual(loadRecords(storage), { endless: 33.3, grades: {}, tries: {}, sends: {} });
});

test('완등 방식: 첫 시도 완등은 플래시, 떨어진 뒤 완등은 레드포인트(몇 번째 시도), 이미 오른 루트는 다시 세지 않는다', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const rec = loadRecords(storage);
  // 하양: 첫 시도에 완등 → 플래시
  assert.deepEqual(recordSend(storage, rec, 'white'), { style: 'flash', attempt: 1 });
  saveGradeTime(storage, rec, 'white', 20000);
  assert.equal(recordSend(storage, rec, 'white'), null);
  assert.equal(recordFall(storage, rec, 'white'), 0);
  // 노랑: 두 번 떨어지고 세 번째에 완등 → 레드포인트 3번째
  assert.equal(recordFall(storage, rec, 'yellow'), 1);
  assert.equal(recordFall(storage, rec, 'yellow'), 2);
  assert.deepEqual(recordSend(storage, rec, 'yellow'), { style: 'redpoint', attempt: 3 });
  assert.equal(recordFall(storage, rec, 'nope'), 0);
  // 저장했다가 다시 읽어도 같다
  const back = loadRecords(storage);
  assert.deepEqual(back.sends, { white: { style: 'flash', attempt: 1 }, yellow: { style: 'redpoint', attempt: 3 } });
  assert.deepEqual(back.tries, { yellow: 2 });
  // 이 기능 전에 완등한 기록(시간만 있음)은 방식을 지어내지 않는다
  const old = new Map<string, string>([['climino.best.v2', JSON.stringify({ endless: 3, grades: { orange: 9000 } })]]);
  const oldStorage = { getItem: (k: string) => old.get(k) ?? null, setItem: (k: string, v: string) => void old.set(k, v) };
  const r2 = loadRecords(oldStorage);
  assert.equal(recordSend(oldStorage, r2, 'orange'), null);
  // 깨진 값은 버린다
  old.set('climino.best.v2', JSON.stringify({ tries: { red: -1, blue: 2.5, green: 4 }, sends: { red: { style: 'wow', attempt: 1 }, green: { style: 'redpoint', attempt: 5 } } }));
  const r3 = loadRecords(oldStorage);
  assert.deepEqual(r3.tries, { green: 4 });
  assert.deepEqual(r3.sends, { green: { style: 'redpoint', attempt: 5 } });
});

test('자동 발: 한 손으로 천천히 멀리 뻗어도 발이 따라 올라와 힘이 크게 빠지지 않는다', () => {
  // 예전에는 뻗는 동안 발이 옆 홀드에 남거나 빠져 시드 7은 14, 42는 11쯤 빠졌다(지금 7·4쯤)
  for (const seed of [7, 42, 5]) {
    const w = new EndlessWall(seed);
    w.ensureUpTo(20);
    const c = new Climb(() => w.holds, { autoFeet: true });
    const DT = 1 / 120;
    for (let t = 0; t < 1.5; t += DT) c.update(DT, null);
    const target = w.holds
      .filter((h) => h.kind !== 'foot' && c.handReaches(0, h) && h.id !== c.hands[0]?.id && h.id !== c.hands[1]?.id)
      .sort((a, b) => b.y - a.y)[0];
    const start = { x: c.pose.handL.x, y: c.pose.handL.y };
    const st0 = c.stamina;
    let spent = NaN;
    for (let t = 0; t < 2.5 && Number.isNaN(spent); t += DT) {
      const f = Math.min(1, t / 2);
      const at = { x: start.x + (target.x - start.x) * f, y: start.y + (target.y - start.y) * f };
      const ev = c.update(DT, { kind: 'reach', hand: 0, at });
      if (ev.includes('grab') || ev.includes('match')) spent = st0 - c.stamina;
    }
    assert.ok(spent <= 9, `시드 ${seed}: 잡을 때까지 힘 ${spent.toFixed(1)} 씀`);
  }
});

test('뛰어 잡기(기본 조작): 노란 점선 홀드를 가리키고 놓으면 뛰고, 뻗던 손이 저절로 잡지 않는다', () => {
  const holds: Hold[] = [...START, { id: 2, x: 0.2, y: 4.3, kind: 'jug' }, { id: 3, x: 0.2, y: 1.0, kind: 'jug' }];
  const c = new Climb(() => holds);
  for (let t = 0; t < 1; t += DT) c.update(DT, null);
  // 오른손(1)은 걸어서는 안 닿고 뛰면 닿는다. 아래 홀드로는 뛰지 않는다
  assert.equal(c.dynoFor(1, holds[2]), true);
  assert.equal(c.dynoFor(1, holds[3]), false);
  // 손을 그쪽으로 뻗던 중(조종판)이라도 놓으면 뛴다
  c.update(DT, { kind: 'reach', hand: 1, at: { x: 0.2, y: 4.3 } });
  for (let t = 0; t < 0.2; t += DT) c.update(DT, null);
  c.update(DT, { kind: 'reach', hand: 1, at: null });
  const ev = c.update(DT, { kind: 'limb', limb: 1, hold: holds[2] });
  assert.ok(ev.includes('dyno'), ev.join());
  assert.deepEqual(c.aim, [null, null], '뻗던 손은 거둔다(누를 때 잡음)');
  // 누르지 않으면 꼭짓점을 지나 떨어진다(저절로 잡지 않음)
  const evs: string[] = [];
  for (let t = 0; t < 2 && c.status === 'climbing'; t += DT) evs.push(...c.update(DT, null));
  assert.equal(c.failReason, 'missed', evs.join());
});

test('도전 루트: 쉬는 자리(큰 홀드 + 아래 발 홀드)가 3m쯤마다 표시된다', () => {
  for (const g of GRADES) {
    const mine = buildGradeRoute(g).filter((h) => !h.off);
    const rests = mine.filter((h) => h.rest);
    assert.ok(rests.length >= Math.floor((g.height - WALL.startHoldY) / 3) - 1, `${g.name} 쉬는 자리 ${rests.length}개`);
    for (const r of rests) {
      assert.equal(r.kind, 'jug', `${g.name} 쉬는 자리는 큰 홀드`);
      assert.ok(mine.some((f) => f.kind === 'foot' && r.y - f.y > 1.2 && r.y - f.y < 1.9 && Math.abs(f.x - r.x) < 0.5), `${g.name} ${r.y.toFixed(1)}m 아래 발 홀드`);
    }
  }
});
