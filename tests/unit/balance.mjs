// 밸런스 보기: 시드 여러 개로 봇을 돌려 모드별 높이 평균·최소·최대를 찍는다.
// 실행: node tests/unit/balance.mjs
import { playEndless } from './bots.ts';

for (const kind of ['reach', 'swing', 'jump']) {
  const rows = [];
  for (let seed = 1; seed <= 12; seed += 1) rows.push(playEndless(kind, seed, 600));
  const h = rows.map((r) => r.height);
  const s = rows.map((r) => r.seconds);
  const reasons = {};
  for (const r of rows) reasons[r.failReason ?? r.status] = (reasons[r.failReason ?? r.status] ?? 0) + 1;
  const avg = (a) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1);
  console.log(
    `${kind.padEnd(5)} 높이 평균 ${avg(h)}m 최소 ${Math.min(...h).toFixed(1)} 최대 ${Math.max(...h).toFixed(1)} | 시간 평균 ${avg(s)}초 | 끝난 이유 ${JSON.stringify(reasons)}`,
  );
}
