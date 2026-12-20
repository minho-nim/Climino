// 밸런스 보기: 봇으로 도전 루트(색깔 난이도)와 무한 모드를 돌려 숫자를 찍는다.
// 실행: node tests/unit/balance.mjs
import { GRADES, playEndless, playGrade } from './bots.ts';

console.log('도전 루트');
for (const g of GRADES) {
  const r = playGrade(g);
  console.log(`  ${g.name.padEnd(3)} ${g.v.padEnd(3)} 높이 ${g.height}m → ${r.status} ${r.failReason ?? ''} ${r.seconds.toFixed(1)}초 손 ${r.moves}번 뛰기 ${r.dynos}번`);
}
const rows = [];
for (let seed = 1; seed <= 12; seed += 1) rows.push(playEndless(seed, 600));
const h = rows.map((r) => r.height);
const s = rows.map((r) => r.seconds);
const reasons = {};
for (const r of rows) reasons[r.failReason ?? r.status] = (reasons[r.failReason ?? r.status] ?? 0) + 1;
const avg = (a) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1);
console.log(`무한 높이 평균 ${avg(h)}m 최소 ${Math.min(...h).toFixed(1)} 최대 ${Math.max(...h).toFixed(1)} | 시간 평균 ${avg(s)}초 | 끝난 이유 ${JSON.stringify(reasons)}`);
console.log('  ' + rows.map((r) => r.height.toFixed(0)).join(' '));
