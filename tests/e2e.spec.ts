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

/** 잡기 모드: 닿는 홀드 중 가장 높은 것을 실제로 클릭한다. */
async function climbOneHold(page: Page): Promise<boolean> {
  const reachable = await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.reachable());
  const top = reachable.sort((a, b) => b.y - a.y)[0];
  if (!top) return false;
  const pos = await page.evaluate((id) => window.__THREE_GAME_TEST_HOOKS__!.holdScreenPos(id), top.id);
  if (!pos) return false;
  const p = await canvasPoint(page, pos);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(260);
  return true;
}

test('첫 화면이 뜨고 가로 넘침·콘솔 오류가 없다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await expect(page.getByRole('heading', { name: 'Climino' })).toBeVisible();
  await expect(page.getByRole('button', { name: /홀드 잡기/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  expect(errors).toEqual([]);
});

test('홀드 잡기: 닿는 홀드를 눌러 오르고 힘이 줄어든다', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /홀드 잡기/ }).click();
  await expect(page.locator('#hud')).toBeVisible();
  for (let i = 0; i < 6; i += 1) expect(await climbOneHold(page)).toBe(true);
  const after = await diag(page);
  expect(after.height).toBeGreaterThan(2);
  expect(after.meter!).toBeLessThan(1);

  // 중간에 나가도 오른 높이가 최고 기록에 남는다
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await expect(page.locator('[data-best="reach"]')).not.toHaveText('최고 0.0m');

  expect(errors).toEqual([]);
});

test('흔들기: 흔들면 몸이 움직이고, 놓을 수 있고, 가만히 있으면 미끄러져 떨어진다', async ({ page }, info) => {
  test.skip(info.project.name.includes('mobile'), '키보드 조작은 데스크톱에서');
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /흔들기/ }).click();
  const x0 = (await diag(page)).body!.x;
  // 그네라서 한 순간의 위치는 처음 자리로 돌아올 수 있다: 누르는 동안 크게 움직이는 순간이 있는지 본다
  await page.keyboard.down('ArrowRight');
  await expect.poll(async () => Math.abs((await diag(page)).body!.x - x0), { intervals: [50] }).toBeGreaterThan(0.2);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.press('Space');
  await expect.poll(async () => (await diag(page)).events.release ?? 0).toBe(1);

  // 다시 시작해 가만히 매달려 있으면 악력이 다해 미끄러져 떨어진다
  await page.getByRole('button', { name: '일시정지' }).click();
  await page.locator('#pause-home').click();
  await page.getByRole('button', { name: /흔들기/ }).click();
  await expect(page.locator('#screen-over')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#over-reason')).toHaveText('손이 미끄러졌어요');
  await page.getByRole('button', { name: '다시 오르기' }).click();
  await expect(page.locator('#hud')).toBeVisible();
  expect((await diag(page)).status).toBe('climbing');
  expect(errors).toEqual([]);
});

test('흔들기(휴대폰): 터치 버튼으로 흔들고 놓는다', async ({ page }, info) => {
  test.skip(!info.project.name.includes('mobile'), '터치 버튼은 휴대폰에서');
  await open(page);
  await page.getByRole('button', { name: /흔들기/ }).click();
  await expect(page.locator('#touch-controls')).toBeVisible();
  const right = (await page.locator('#btn-right').boundingBox())!;
  const x0 = (await diag(page)).body!.x;
  await page.mouse.move(right.x + right.width / 2, right.y + right.height / 2);
  await page.mouse.down();
  await expect.poll(async () => Math.abs((await diag(page)).body!.x - x0), { intervals: [50] }).toBeGreaterThan(0.2);
  await page.mouse.up();
  await page.locator('#btn-release').tap();
  await expect.poll(async () => (await diag(page)).events.release ?? 0).toBe(1);
});

test('점프: 저절로 튀어 오르고 좌우로 움직인다(바닥은 4m 전까지 받쳐 줌)', async ({ page }, info) => {
  const errors = watchErrors(page);
  await open(page);
  await page.getByRole('button', { name: /점프/ }).click();
  const x0 = (await diag(page)).body!.x;
  if (info.project.name.includes('mobile')) {
    const left = (await page.locator('#btn-left').boundingBox())!;
    await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();
  } else {
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(400);
    await page.keyboard.up('ArrowLeft');
  }
  const d = await diag(page);
  expect(d.body!.x).toBeLessThan(x0 - 0.3);
  expect(d.height).toBeGreaterThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('루트 만들기 → 시험 오르기 → 링크 → 친구가 도전', async ({ page, context }) => {
  const errors = watchErrors(page);
  await open(page);
  await page.evaluate(() => localStorage.clear());
  await page.getByRole('button', { name: /루트 만들어/ }).click();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.getByRole('button', { name: '시험 오르기' })).toBeDisabled();

  const spots = [
    [0, 2.2],
    [0.5, 2.4],
    [0.2, 3.4],
    [0.6, 4.4],
    [0.1, 5.4],
  ];
  for (const [x, y] of spots) {
    const pos = await page.evaluate(([px, py]) => window.__THREE_GAME_TEST_HOOKS__!.wallScreenPos(px, py), [x, y]);
    const p = await canvasPoint(page, pos);
    await page.mouse.click(p.x, p.y);
  }
  await expect(page.locator('#editor-info')).toContainText('홀드 5개');
  await page.getByRole('radio', { name: '잡기' }).click();
  await page.getByRole('button', { name: '시험 오르기' }).click();
  await expect(page.locator('#hud')).toBeVisible();

  for (let i = 0; i < 8 && (await diag(page)).screen === 'play'; i += 1) await climbOneHold(page);
  await expect(page.locator('#screen-clear')).toBeVisible();
  await expect(page.locator('#clear-title')).toHaveText('루트 완등');
  const link = await page.locator('#share-link').inputValue();
  expect(link).toMatch(/#r=[A-Za-z0-9_-]+$/);

  // 친구 화면
  const friend = await context.newPage();
  const friendErrors = watchErrors(friend);
  await open(friend, link);
  await expect(friend.locator('#challenge-banner')).toBeVisible();
  await expect(friend.locator('#challenge-text')).toContainText('홀드 잡기 모드 · 홀드 5개');
  await friend.getByRole('button', { name: '도전하기' }).click();
  await expect(friend.locator('#hud-sub')).toContainText('친구');
  for (let i = 0; i < 8 && (await diag(friend)).screen === 'play'; i += 1) await climbOneHold(friend);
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
  await expect(page.getByRole('button', { name: /홀드 잡기/ })).toBeVisible();
  expect(errors).toEqual([]);
});
