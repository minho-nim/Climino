import { expect, test, type Page } from '@playwright/test';

// 진짜 입력(클릭·키보드·터치)으로 게임을 한 바퀴 돌려 보는 시험.

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

const diag = (page: Page) => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!);

async function open(page: Page, url = '/', opts: { howto?: boolean } = {}): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 5);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(7));
  if (!opts.howto) await skipHowto(page);
}

/** 플레이 방법을 이미 본 것으로 한다(처음 시작 화면을 건너뜀) */
async function skipHowto(page: Page): Promise<void> {
  await page.evaluate(() => localStorage.setItem('climino.settings.v1', JSON.stringify({ ...JSON.parse(localStorage.getItem('climino.settings.v1') ?? '{}'), howtoSeen: true })));
}

async function canvasPoint(page: Page, p: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const box = (await page.locator('#game-canvas').boundingBox())!;
  return { x: box.x + p.x, y: box.y + p.y };
}

/** 몸이 자리 잡을 때까지 기다린다(손을 옮기는 중이 아니고 흔들림이 작음). */
async function settle(page: Page): Promise<void> {
  // 루트 읽기 중이면 출발부터
  if ((await diag(page)).preview) await page.locator('#read-go').click();
  await expect
    .poll(async () => {
      const d = await diag(page);
      return d.screen !== 'play' || (!d.preview && !d.busy && d.speed < 0.8);
    }, { intervals: [60], timeout: 6000 })
    .toBe(true);
}

/** 사람처럼 오른다: 힘이 적으면 쉬고, 지금 잡은 곳보다 조금 위의 닿는 홀드로 그 손을 끌어다 놓고, 발을 올린다. */
async function climbOneHold(page: Page): Promise<boolean> {
  await settle(page);
  if ((await diag(page)).screen !== 'play') return false;
  // 힘이 반 아래면, 쉬는 자세(힘 막대 '쉬는 중')일 때만 쉬며 채운다. 아니면 계속 오른다(사람처럼)
  await expect.poll(async () => {
    const d = await diag(page);
    const resting = (await page.locator('#hud-meter-label').textContent())?.includes('쉬는 중');
    return d.screen !== 'play' || (d.meter ?? 1) > 0.6 || !resting;
  }, { intervals: [100], timeout: 8000 }).toBe(true).catch(() => undefined);
  const held = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.heldTop());
  const all = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable());
  const top = all.find((h) => h.kind === 'top') ?? all.filter((h) => h.y > held + 0.1).sort((a, b) => a.y - b.y)[0] ?? all.sort((a, b) => b.y - a.y)[0];
  if (!top) return false;
  const hook = (name: string) => page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos(n), name);
  const from = await hook(top.hand === 0 ? 'handL' : 'handR');
  const to = await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), top.id);
  if (!from || !to) return false;
  const before = await diag(page);
  const grabs = (before.events.grab ?? 0) + (before.events.match ?? 0);
  const a = await canvasPoint(page, from);
  const b = await canvasPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 10 });
  // 손이 따라가 홀드를 잡을 때까지 누른 채 기다린다
  await expect
    .poll(async () => {
      const d = await diag(page);
      return d.screen !== 'play' || (d.events.grab ?? 0) + (d.events.match ?? 0) > grabs;
    }, { intervals: [50], timeout: 3000 })
    .toBe(true)
    .catch(() => undefined);
  await page.mouse.up();
  await page.waitForTimeout(100);
  // 기본 모드는 발이 저절로 따라온다. 고급 모드만 발을 직접 올린다
  if (!(await diag(page)).autoFeet) await stepFootUp(page);
  return true;
}

/** 낮은 발을 편한 높이의 발 홀드로 끌어 올린다 */
async function stepFootUp(page: Page): Promise<void> {
  if ((await diag(page)).screen !== 'play') return;
  // 엉덩이 아래 편한 높이(몸통보다 0.9m 아래)에 가장 가까운 발 홀드
  const by = (await diag(page)).body!.y;
  const holds = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.footReachable());
  const top = holds.sort((a, b) => Math.abs(a.y - (by - 0.9)) - Math.abs(b.y - (by - 0.9)))[0];
  if (!top) return;
  const l = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('footL'));
  const r = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('footR'));
  if (!l || !r) return;
  const from = l.y >= r.y ? l : r; // 화면에서 아래쪽 발
  const to = await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), top.id);
  if (!to) return;
  const a = await canvasPoint(page, from);
  const b = await canvasPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(350);
}

async function clickWall(page: Page, x: number, y: number): Promise<void> {
  const pos = await page.evaluate(([px, py]) => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(px, py), [x, y]);
  const p = await canvasPoint(page, pos);
  await page.mouse.click(p.x, p.y);
}

test('첫 화면: 모드 셋(도전·무한·만들기)이 뜨고 가로 넘침·콘솔 오류가 없다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await expect(page.getByRole('heading', { name: 'Climino' })).toBeVisible();
  for (const name of [/^도전 빨리/, /^무한 멀리/, /^만들기 공유/]) await expect(page.getByRole('button', { name })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  expect(errors).toEqual([]);
});

test('무한: 손을 끌어 홀드에 놓으며 오르면 몸이 따라 올라가고 힘이 줄어든다', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect(page.locator('#hud')).toBeVisible();
  const y0 = (await diag(page)).body!.y;
  for (let i = 0; i < 8 && (await diag(page)).height < 2; i += 1) await climbOneHold(page);
  await settle(page);
  const after = await diag(page);
  expect(after.height).toBeGreaterThan(1.5);
  expect(after.body!.y).toBeGreaterThan(y0 + 1);
  expect(after.meter!).toBeLessThan(1);
  expect(after.events.grab ?? 0).toBeGreaterThanOrEqual(3);

  // 중간에 나가도 오른 높이가 최고 기록에 남는다
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await expect(page.locator('[data-best="endless"]')).not.toHaveText('최고 0.0m');
  expect(errors).toEqual([]);
});

/** 화면에서 a를 눌러 b로 끌어 놓는다 */
async function dragOnCanvas(page: Page, a: { x: number; y: number }, b: { x: number; y: number }): Promise<void> {
  const pa = await canvasPoint(page, a);
  const pb = await canvasPoint(page, b);
  await page.mouse.move(pa.x, pa.y);
  await page.mouse.down();
  await page.mouse.move(pb.x, pb.y, { steps: 8 });
  await page.mouse.up();
}

test('몸 기술(고급 모드): 발을 끌어 홀드에 올리고, 몸통을 아래로 당겼다 놓으면 뛰어오른다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.getByText('고급 모드', { exact: true }).click();
  await expect(page.locator('#advanced-toggle')).toBeChecked();
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
  expect((await diag(page)).autoFeet).toBe(false);
  for (let i = 0; i < 2; i += 1) await climbOneHold(page);
  await settle(page);

  // 발 하나를 떼서(빈 벽에 놓기) 다시 닿는 발 홀드로 끌어 올린다
  const foot = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('footL'));
  expect(foot).not.toBeNull();
  const away = await page.evaluate(([x, y]) => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(x, y), [-2.2, (await diag(page)).body!.y - 1.2]);
  await dragOnCanvas(page, foot!, away);
  await settle(page);
  const holds = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.footReachable());
  expect(holds.length).toBeGreaterThan(0);
  const by = (await diag(page)).body!.y;
  const target = holds.sort((a, b) => Math.abs(a.y - (by - 0.9)) - Math.abs(b.y - (by - 0.9)))[0];
  const from = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('footL'));
  const to = await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), target.id);
  const steps = async () => {
    const ev = (await diag(page)).events;
    return (ev.step ?? 0) + (ev.heel ?? 0);
  };
  const s0 = await steps();
  await dragOnCanvas(page, from!, to!);
  await expect.poll(steps).toBeGreaterThan(s0);

  // 몸통을 아래로 당겼다 놓으면 위로 뛴다
  await settle(page);
  const body = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('body'));
  const y0 = (await diag(page)).body!.y;
  await dragOnCanvas(page, body!, { x: body!.x, y: body!.y + 90 });
  await expect.poll(async () => (await diag(page)).events.dyno ?? 0).toBeGreaterThan(0);
  await expect.poll(async () => (await diag(page)).body!.y, { timeout: 2000 }).toBeGreaterThan(y0 + 0.3);
  expect(errors).toEqual([]);
});

test('휴대폰 조종판: 아래 판을 밀면 그 손이 뻗어 홀드를 잡고(조금 비껴도 붙음), 잡으면 더 밀거나 떼도 잡은 채다', async ({ page, isMobile }) => {
  test.skip(!isMobile, '조종판은 터치 화면에서만');
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
  await settle(page);
  const box = (await page.locator('#game-canvas').boundingBox())!;
  // 등반가가 조종판(아래 24%)에 가리지 않는다
  const body = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('body'));
  expect(body!.y).toBeLessThan(box.height * 0.76 - 40);
  // 지금 잡은 곳보다 높은 닿는 홀드로, 그 손 판을 그만큼 민다
  const all = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable());
  const held = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.heldTop());
  const target = all.filter((h) => h.y > held + 0.1).sort((a, b) => a.y - b.y)[0];
  expect(target).toBeTruthy();
  const hand = (await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos(n), target.hand === 0 ? 'handL' : 'handR'))!;
  const hold = (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), target.id))!;
  const start = { x: box.x + box.width * (target.hand === 0 ? 0.25 : 0.75), y: box.y + box.height - 60 };
  // 조준 보정: 홀드에서 조금 비껴 밀어도 그 홀드로 붙는다
  const end = { x: start.x + (hold.x - hand.x) / 1.6 + 6, y: start.y + (hold.y - hand.y) / 1.6 - 4 };
  const cdp = await page.context().newCDPSession(page);
  const grabs = (await diag(page)).events.grab ?? 0;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y, id: 1 }] });
  for (let i = 1; i <= 8; i += 1) {
    const t = i / 8;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t, id: 1 }] });
  }
  await expect.poll(async () => (await diag(page)).events.grab ?? 0, { timeout: 3000 }).toBeGreaterThan(grabs);
  // 잡으면 고정: 손가락을 더 밀어도 그 홀드를 놓지 않는다
  for (let i = 1; i <= 4; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: end.x + 10 * i, y: end.y - 25 * i, id: 1 }] });
  }
  await page.waitForTimeout(400);
  expect((await diag(page)).hands).toBe(2);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
  const d = await diag(page);
  expect(d.hands).toBe(2);
  expect(d.status).toBe('climbing');
  expect(errors).toEqual([]);
});

test('휴대폰 조종판: 홀드 쪽으로 휙 밀고 바로 떼도 손이 마저 가서 잡는다', async ({ page, isMobile }) => {
  test.skip(!isMobile, '조종판은 터치 화면에서만');
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
  await settle(page);
  const box = (await page.locator('#game-canvas').boundingBox())!;
  const all = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable());
  const held = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.heldTop());
  const target = all.filter((h) => h.y > held + 0.1).sort((a, b) => a.y - b.y)[0];
  const hand = (await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos(n), target.hand === 0 ? 'handL' : 'handR'))!;
  const hold = (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), target.id))!;
  const pad = (await page.evaluate((i) => window.__THREE_GAME_TEST_HOOKS__!.padRect(i), target.hand))!;
  const start = { x: box.x + pad.x + pad.w / 2, y: box.y + pad.y + pad.h * 0.7 };
  const end = { x: start.x + (hold.x - hand.x) / 1.6, y: start.y + (hold.y - hand.y) / 1.6 };
  const cdp = await page.context().newCDPSession(page);
  const grabs = async () => {
    const ev = (await diag(page)).events;
    return (ev.grab ?? 0) + (ev.match ?? 0);
  };
  const g0 = await grabs();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: end.x, y: end.y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(grabs, { timeout: 2500 }).toBeGreaterThan(g0);
  await page.waitForTimeout(300);
  expect((await diag(page)).hands).toBe(2);
  expect(errors).toEqual([]);
});

test('처음 시작하면 플레이 방법이 먼저 뜨고, 시작하기를 누르면 발은 저절로 디디며 오른다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/', { howto: true });
  await page.evaluate(() => localStorage.clear());
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect(page.locator('#screen-howto')).toBeVisible();
  await expect(page.locator('#screen-howto')).toContainText('손 뻗기');
  await expect(page.locator('#screen-howto')).toContainText('발은 저절로 따라와요');
  // 홀드 종류 표: 여섯 가지가 벽과 같은 그림으로 그려진다
  await expect(page.locator('#screen-howto .hold-legend li')).toHaveCount(6);
  await expect(page.locator('#screen-howto .hold-legend')).toContainText('작은 홀드');
  await expect
    .poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>('#screen-howto canvas[data-hold]')].every((c) => c.width > 0 && c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data[3] > 0)))
    .toBe(true);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.getByRole('button', { name: '시작하기' }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
  expect((await diag(page)).autoFeet).toBe(true);
  // 한 번 본 뒤에는 바로 시작하고, 처음 화면 버튼으로 다시 볼 수 있다
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await page.getByRole('button', { name: '플레이 방법 보기' }).click();
  await expect(page.locator('#screen-howto')).toBeVisible();
  await page.getByRole('button', { name: '알겠어요' }).click();
  await expect(page.locator('#screen-title')).toBeVisible();
  expect(errors).toEqual([]);
});

test('고급 모드 휴대폰: 발 조종판을 밀었다 떼면 그 발이 홀드에 디딘다', async ({ page, isMobile }) => {
  test.skip(!isMobile, '조종판은 터치 화면에서만');
  const errors = watchErrors(page);
  await open(page);
  await page.getByText('고급 모드', { exact: true }).click();
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
  await settle(page);
  const box = (await page.locator('#game-canvas').boundingBox())!;
  const padL = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.padRect(2)))!;
  expect(padL).not.toBeNull();
  // 발 조종판은 손 조종판 아래 줄, 등반가는 판 위에 보인다
  const handPad = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.padRect(0)))!;
  expect(padL.y).toBeGreaterThan(handPad.y + handPad.h);
  const body = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('body')))!;
  expect(body.y).toBeLessThan(handPad.y - 20);
  // 왼발을 엉덩이 아래 편한 발 홀드로
  const by = (await diag(page)).body!.y;
  const holds = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.footReachable());
  const foot = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('footL')))!;
  const target = holds
    .map((h) => ({ h, d: Math.abs(h.y - (by - 0.9)) }))
    .sort((a, b) => a.d - b.d)[0]?.h;
  expect(target).toBeTruthy();
  const hold = (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), target!.id))!;
  const start = { x: box.x + padL.x + padL.w / 2, y: box.y + padL.y + padL.h / 2 };
  const end = { x: start.x + (hold.x - foot.x) / 1.6, y: start.y + (hold.y - foot.y) / 1.6 };
  const steps = async () => {
    const ev = (await diag(page)).events;
    return (ev.step ?? 0) + (ev.heel ?? 0);
  };
  const s0 = await steps();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y, id: 1 }] });
  for (let i = 1; i <= 8; i += 1) {
    const t = i / 8;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t, id: 1 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(steps, { timeout: 3000 }).toBeGreaterThan(s0);
  expect((await diag(page)).status).toBe('climbing');
  expect(errors).toEqual([]);
});

test('도전: 색깔 난이도 루트를 골라 완등하면 시간이 기록되고 다음 난이도가 열린다', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => localStorage.clear());
  await skipHowto(page);
  await page.getByRole('button', { name: /^도전 빨리/ }).click();
  await expect(page.locator('#screen-grades')).toBeVisible();
  await expect(page.locator('.grade-btn')).toHaveCount(8);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);

  await page.getByRole('button', { name: /하양 VB/ }).click();
  await expect(page.locator('#hud-sub')).toContainText('하양 VB');
  // 루트 읽기: 출발 전에 카메라가 꼭대기까지 훑는다. 그동안 시계는 멈춰 있고, 출발을 눌러야 시작
  await expect(page.locator('#hud-hint')).toContainText('루트 읽기');
  expect((await diag(page)).preview).toBe(true);
  const startY = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(0, 2)))!.y;
  // 카메라가 위로 올라가 바닥 쪽이 화면 아래로 내려간다
  await expect
    .poll(async () => (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(0, 2)))!.y - startY, { timeout: 3000 })
    .toBeGreaterThan(80);
  expect((await diag(page)).elapsedMs).toBe(0);
  // 다 훑어도 저절로 출발하지 않고 기다린다(직접 더 볼 수 있게)
  await page.waitForTimeout(4500);
  expect((await diag(page)).preview).toBe(true);
  expect((await diag(page)).elapsedMs).toBe(0);
  await page.locator('#read-go').click();
  await expect.poll(async () => (await diag(page)).preview).toBe(false);
  await expect(page.locator('#hud-hint')).toContainText('하양 홀드만');
  // 알림은 아래 알림 줄에: 사람(몸통)보다 아래, 조종판보다 위
  await expect(page.locator('#hud-hint')).toHaveClass(/show/);
  await page.waitForTimeout(300);
  const hintBox = (await page.locator('#hud-hint').boundingBox())!;
  const canvasBox = (await page.locator('#game-canvas').boundingBox())!;
  const pad = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.padRect(0));
  const bodyPos = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('body')))!;
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(canvasBox.y + (pad ? pad.y : canvasBox.height) + 1);
  expect(hintBox.y).toBeGreaterThan(canvasBox.y + bodyPos.y + 60);
  for (let i = 0; i < 24 && (await diag(page)).screen === 'play'; i += 1) await climbOneHold(page);
  await expect(page.locator('#screen-clear')).toBeVisible();
  // 처음 시도에 완등하면 플래시
  await expect(page.locator('#clear-title')).toHaveText('⚡ 플래시!');
  await expect(page.locator('#clear-compare')).toContainText('첫 시도');
  await expect(page.locator('#clear-next')).toHaveText('다음: 노랑 V0');
  await expect(page.locator('#share-box')).toBeHidden();

  // 다시보기: 방금 오른 장면을 GIF로 만들어 저장·공유할 수 있다
  // 휴대폰 공유 창을 흉내 낸다(시험 브라우저에는 없음): 무엇을 넘겼는지 기록
  await page.evaluate(() => {
    const w = window as unknown as { __shared?: ShareData };
    Object.assign(navigator, { canShare: () => true, share: async (d: ShareData) => void (w.__shared = d) });
  });
  await page.locator('#screen-clear .replay-make').click();
  await expect(page.locator('#screen-clear .replay-img')).toBeVisible({ timeout: 15000 });
  const head = await page.evaluate(async () => {
    const a = document.querySelector<HTMLAnchorElement>('#screen-clear .replay-save')!;
    const buf = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
    const img = document.querySelector<HTMLImageElement>('#screen-clear .replay-img')!;
    return { magic: String.fromCharCode(...buf.slice(0, 6)), size: buf.length, w: img.naturalWidth, download: a.download };
  });
  expect(head.magic).toBe('GIF89a');
  expect(head.size).toBeGreaterThan(10_000);
  expect(head.w).toBeGreaterThan(100);
  expect(head.download).toMatch(/^climino-\d+\.gif$/);
  await expect(page.locator('#screen-clear .replay-save')).toBeVisible();
  // 아이폰은 '사진에 저장' → 공유 창에 GIF 파일만 넘겨 '이미지 저장'으로 사진 앱에 들어가게 한다
  const iphone = /iPhone/.test(await page.evaluate(() => navigator.userAgent));
  await expect(page.locator('#screen-clear .replay-save')).toHaveText(iphone ? '사진에 저장' : '저장하기');
  if (iphone) {
    await page.locator('#screen-clear .replay-save').click();
    const shared = await page.evaluate(() => {
      const d = (window as unknown as { __shared?: ShareData }).__shared;
      return d && { files: d.files?.map((f) => [f.type, f.name, f.size]), text: d.text ?? null };
    });
    expect(shared?.files?.[0]?.[0]).toBe('image/gif');
    expect(shared?.files?.[0]?.[1]).toMatch(/^climino-\d+\.gif$/);
    expect(shared?.text).toBeNull();
  }

  await page.locator('#clear-next').click();
  await expect(page.locator('#hud-sub')).toContainText('노랑 V0');
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await expect(page.locator('[data-best="challenge"]')).toHaveText('완등 1/8');
  expect(errors).toEqual([]);
});

test('기본 모드 뛰어 잡기: 루트 읽기에서 출발을 누르고, 노란 점선 홀드로 끌었다 놓으면 뛰며, 꼭짓점에서 누르면 잡는다', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('play-grade-blue'));
  await expect.poll(async () => (await diag(page)).preview).toBe(true);
  const box = (await page.locator('#game-canvas').boundingBox())!;
  await page.locator('#read-go').click();
  await expect.poll(async () => (await diag(page)).preview).toBe(false);
  expect((await diag(page)).events.grab ?? 0).toBe(0);

  // 노란 점선(뛰어야만 닿는) 홀드가 나올 때까지 오른다
  let targets = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.dynoTargets());
  for (let i = 0; i < 20 && !targets.length && (await diag(page)).screen === 'play'; i += 1) {
    await climbOneHold(page);
    await settle(page);
    targets = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.dynoTargets());
  }
  expect(targets.length).toBeGreaterThan(0);
  const t = targets[0];
  const from = (await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos(n), t.hand === 0 ? 'handL' : 'handR'))!;
  const to = (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), t.id))!;
  const a = await canvasPoint(page, from);
  const b = await canvasPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 10 });
  // 놓기 전에는 뛰지 않는다
  await page.waitForTimeout(150);
  expect((await diag(page)).events.dyno ?? 0).toBe(0);
  await page.mouse.up();
  await expect.poll(async () => (await diag(page)).toApex, { intervals: [20], timeout: 2000 }).not.toBeNull();
  // 꼭짓점 바로 앞에서 누른다(누르지 않으면 저절로 잡지 않음)
  await expect.poll(async () => (await diag(page)).toApex ?? -1, { intervals: [5], timeout: 2000 }).toBeLessThan(0.04);
  await page.mouse.click(box.x + box.width / 2, box.y + 300);
  await expect.poll(async () => (await diag(page)).events.catch ?? 0, { timeout: 2000 }).toBe(1);
  const d = await diag(page);
  expect(d.events.dyno).toBe(1);
  expect(d.status).toBe('climbing');
  expect(errors).toEqual([]);
});

test('완등 방식: 루트 목록에 플래시·레드포인트·시도 수가 보이고, 출발한 뒤 그만두면 시도가 하나 는다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() =>
    localStorage.setItem(
      'climino.best.v2',
      JSON.stringify({ endless: 0, grades: { white: 20000, orange: 30000 }, tries: { yellow: 2, orange: 1 }, sends: { white: { style: 'flash', attempt: 1 }, orange: { style: 'redpoint', attempt: 2 } } }),
    ),
  );
  await page.reload();
  await skipHowto(page);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('grades'));
  const btn = (id: string) => page.locator(`[data-grade="${id}"]`);
  await expect(btn('white')).toContainText('⚡ 플래시');
  await expect(btn('orange')).toContainText('레드포인트 2번째');
  await expect(btn('yellow')).toContainText('시도 2번');
  // 노랑에 출발해 한 홀드 오르고 일시정지 → 처음으로: 시도 3번
  await btn('yellow').click();
  await settle(page);
  await climbOneHold(page);
  await page.locator('#pause-button').click();
  await page.locator('#pause-home').click();
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('grades'));
  await expect(btn('yellow')).toContainText('시도 3번');
  expect(errors).toEqual([]);
});

test('루트 읽기: 끌어서 훑고 홀드를 눌러 손 순서를 정하면, 순서대로 잡을 때 계획대로 힘 보너스가 붙는다', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('play-grade-white'));
  await expect.poll(async () => (await diag(page)).preview).toBe(true);
  await expect(page.locator('#read-bar')).toBeVisible();
  // 위로 끌면(손가락을 아래로) 카메라가 위로: 바닥 쪽이 화면 아래로 내려간다
  const box = (await page.locator('#game-canvas').boundingBox())!;
  await page.waitForTimeout(4200);
  const y0 = (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(0, 2)))!.y;
  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 350, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(0, 2)))!.y - y0).toBeGreaterThan(80);
  // 다시 아래로 끌어 출발 자리로
  await page.mouse.move(box.x + box.width / 2, box.y + 350);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 50, { steps: 6 });
  await page.mouse.up();
  // 닿는 홀드 두 개를 순서대로 눌러 계획한다
  const reach = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable());
  const held = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.heldTop());
  const first = reach.filter((h) => h.y > held + 0.1).sort((a, b) => a.y - b.y)[0];
  expect(first).toBeTruthy();
  const at = await canvasPoint(page, (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), first.id))!);
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('#read-count')).toHaveText('손 순서 1수');
  // 한 번 더 누르면 뺀다, 다시 넣는다
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('#read-count')).toHaveText('손 순서 0수');
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('#read-count')).toHaveText('손 순서 1수');
  expect((await diag(page)).elapsedMs).toBe(0);
  await page.locator('#read-go').click();
  await expect.poll(async () => (await diag(page)).preview).toBe(false);
  await expect(page.locator('#hud-hint')).toContainText('계획 1수');
  await expect(page.locator('#read-bar')).toBeHidden();
  // 계획한 홀드를 잡으면 '계획대로'
  const from = (await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos(n), first.hand === 0 ? 'handL' : 'handR'))!;
  const to = (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), first.id))!;
  const a = await canvasPoint(page, from);
  const b = await canvasPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.waitForTimeout(500);
  await page.mouse.up();
  await expect.poll(async () => (await diag(page)).planHits, { timeout: 4000 }).toBe(1);
  expect(errors).toEqual([]);
});

test('게임 중 홀드 설명: 작은 홀드를 처음 겨누면 설명이 뜨고, 일시정지 화면에 홀드 표가 있다', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('play-grade-black'));
  await expect.poll(async () => (await diag(page)).preview).toBe(true);
  await page.locator('#read-go').click();
  await expect.poll(async () => (await diag(page)).preview).toBe(false);

  // 작은 홀드가 손에 닿을 때까지 오른다
  const crimp = async () => {
    const held = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.heldTop());
    return (await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable())).find((h) => h.kind === 'crimp' && h.y > held + 0.1);
  };
  let c = await crimp();
  for (let i = 0; i < 12 && !c && (await diag(page)).screen === 'play'; i += 1) {
    await climbOneHold(page);
    await settle(page);
    c = await crimp();
  }
  expect(c).toBeTruthy();
  const from = (await page.evaluate((n) => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos(n), c!.hand === 0 ? 'handL' : 'handR'))!;
  const to = (await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), c!.id))!;
  const a = await canvasPoint(page, from);
  const b = await canvasPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await expect(page.locator('#hud-hint')).toContainText('작은 홀드');
  await page.mouse.up();

  await page.locator('#pause-button').click();
  await expect(page.locator('#screen-pause .hold-legend li')).toHaveCount(6);
  await expect(page.locator('#screen-pause')).toContainText('발만 디뎌요');
  expect(errors).toEqual([]);
});

test('만들기 → 시험 오르기 → 링크 → 친구가 도전', async ({ page, context }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => localStorage.clear());
  await skipHowto(page);
  await page.getByRole('button', { name: /^만들기 공유/ }).click();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.getByRole('button', { name: '시험 오르기' })).toBeDisabled();

  for (const [x, y] of [[0, 2.2], [0.5, 2.4], [0.2, 3.4], [0.6, 4.4], [0.1, 5.4]]) await clickWall(page, x, y);
  // 같은 자리를 세 번 누르면 큰 홀드 → 작은 홀드 → 발 홀드
  for (let i = 0; i < 3; i += 1) await clickWall(page, 0.3, 0.7);
  await expect(page.locator('#editor-info')).toContainText('홀드 6개');
  await page.getByRole('button', { name: '시험 오르기' }).click();
  await expect(page.locator('#hud')).toBeVisible();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');

  for (let i = 0; i < 10 && (await diag(page)).screen === 'play'; i += 1) await climbOneHold(page);
  await expect(page.locator('#screen-clear')).toBeVisible();
  await expect(page.locator('#clear-title')).toHaveText('루트 완등');
  const link = await page.locator('#share-link').inputValue();
  expect(link).toMatch(/#r=[A-Za-z0-9_-]+$/);

  // 친구 화면
  const friend = await context.newPage();
  const friendErrors = watchErrors(friend);
  await open(friend, link);
  await expect(friend.locator('#challenge-banner')).toBeVisible();
  await expect(friend.locator('#challenge-text')).toContainText('홀드 6개');
  await friend.getByRole('button', { name: '도전하기' }).click();
  await expect(friend.locator('#hud-sub')).toContainText('친구');
  await expect.poll(async () => (await diag(friend)).screen).toBe('play');
  for (let i = 0; i < 10 && (await diag(friend)).screen === 'play'; i += 1) await climbOneHold(friend);
  await expect(friend.locator('#screen-clear')).toBeVisible();
  await expect(friend.locator('#clear-compare')).toContainText('친구');
  expect(errors).toEqual([]);
  expect(friendErrors).toEqual([]);
});

test('깨진 링크는 알려 주고 평소처럼 시작한다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '/#r=broken!!');
  await expect(page.locator('#toast')).toContainText('링크가 깨졌어요');
  await expect(page.locator('#challenge-banner')).toBeHidden();
  await expect(page.getByRole('button', { name: /^무한 멀리/ })).toBeVisible();
  expect(errors).toEqual([]);
});
