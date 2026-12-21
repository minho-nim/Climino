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

async function open(page: Page, url = '/'): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 5);
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(7));
}

async function canvasPoint(page: Page, p: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const box = (await page.locator('#game-canvas').boundingBox())!;
  return { x: box.x + p.x, y: box.y + p.y };
}

/** 몸이 자리 잡을 때까지 기다린다(손을 옮기는 중이 아니고 흔들림이 작음). */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const d = await diag(page);
      return d.screen !== 'play' || (!d.busy && d.speed < 0.8);
    }, { intervals: [60], timeout: 4000 })
    .toBe(true);
}

/** 닿는 홀드 중 가장 높은 것을 실제로 클릭한다(꼭대기에 한 손이면 다른 손도 꼭대기로). */
async function climbOneHold(page: Page): Promise<boolean> {
  await settle(page);
  if ((await diag(page)).screen !== 'play') return false;
  const reachable = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable());
  const top = reachable.sort((a, b) => b.y - a.y)[0];
  if (!top) return false;
  const pos = await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), top.id);
  if (!pos) return false;
  const p = await canvasPoint(page, pos);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(150);
  return true;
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

test('무한: 홀드를 눌러 오르면 몸이 따라 올라가고 힘이 줄어든다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect(page.locator('#hud')).toBeVisible();
  const y0 = (await diag(page)).body!.y;
  for (let i = 0; i < 5; i += 1) expect(await climbOneHold(page)).toBe(true);
  await settle(page);
  const after = await diag(page);
  expect(after.height).toBeGreaterThan(1.5);
  expect(after.body!.y).toBeGreaterThan(y0 + 1);
  expect(after.meter!).toBeLessThan(1);
  expect(after.events.grab ?? 0).toBeGreaterThanOrEqual(4);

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

test('몸 기술: 발을 끌어 홀드에 올리고, 몸통을 아래로 당겼다 놓으면 뛰어오른다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /^무한 멀리/ }).click();
  await expect.poll(async () => (await diag(page)).screen).toBe('play');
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
  const target = holds.sort((a, b) => b.y - a.y)[0];
  const from = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('footL'));
  const to = await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), target.id);
  await dragOnCanvas(page, from!, to!);
  await expect.poll(async () => {
    const ev = (await diag(page)).events;
    return (ev.step ?? 0) + (ev.heel ?? 0);
  }).toBeGreaterThan(0);

  // 몸통을 아래로 당겼다 놓으면 위로 뛴다
  await settle(page);
  const body = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.limbScreenPos('body'));
  const y0 = (await diag(page)).body!.y;
  await dragOnCanvas(page, body!, { x: body!.x, y: body!.y + 90 });
  await expect.poll(async () => (await diag(page)).events.dyno ?? 0).toBeGreaterThan(0);
  await expect.poll(async () => (await diag(page)).body!.y, { timeout: 2000 }).toBeGreaterThan(y0 + 0.3);
  expect(errors).toEqual([]);
});

test('도전: 색깔 난이도 루트를 골라 완등하면 시간이 기록되고 다음 난이도가 열린다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => localStorage.clear());
  await page.getByRole('button', { name: /^도전 빨리/ }).click();
  await expect(page.locator('#screen-grades')).toBeVisible();
  await expect(page.locator('.grade-btn')).toHaveCount(8);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);

  await page.getByRole('button', { name: /하양 VB/ }).click();
  await expect(page.locator('#hud-sub')).toContainText('하양 VB');
  for (let i = 0; i < 16 && (await diag(page)).screen === 'play'; i += 1) await climbOneHold(page);
  await expect(page.locator('#screen-clear')).toBeVisible();
  await expect(page.locator('#clear-title')).toHaveText('하양 완등!');
  await expect(page.locator('#clear-next')).toHaveText('다음: 노랑 V0');
  await expect(page.locator('#share-box')).toBeHidden();

  await page.locator('#clear-next').click();
  await expect(page.locator('#hud-sub')).toContainText('노랑 V0');
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await expect(page.locator('[data-best="challenge"]')).toHaveText('완등 1/8');
  expect(errors).toEqual([]);
});

test('만들기 → 시험 오르기 → 링크 → 친구가 도전', async ({ page, context }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => localStorage.clear());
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
