// お庭を、描画なしで1年（または指定の日数）回し、速さと変わり方を書き出す。
//   node tools/garden-year.mjs [地形の早回し M] [日数] [水源 x,y,L/秒 ...]
//   例: node tools/garden-year.mjs 60 365 14,10,0.05
// 水源を省くと、雨だけの1年になる。M は雨の間にも使う（画面では雨の間は garden.js の RAIN_MOST で止める）。
//   RAIN=10 node tools/garden-year.mjs 60 365 14,10,0.05 で、雨の間の上限を画面と同じにできる。

import { Garden } from '../src/garden.js';
import { calendar, DAY, YEAR } from '../src/simtime.js';

export function runGarden({ morph = 20, days = 365, springs = [], seed = 1, rainMost, report } = {}) {
  const g = new Garden({ seed, rainMost: rainMost ?? morph });
  g.request(morph);
  g.setSprings(springs);
  const until = Math.min(YEAR, days * DAY), t0 = performance.now();
  let next = 30 * DAY;
  while (g.time < until - 1e-9) {
    g.tick(until);
    if (report && g.time >= next) { report(g, (performance.now() - t0) / 1000); next += 30 * DAY; }
  }
  return { garden: g, seconds: (performance.now() - t0) / 1000 };
}

if (process.argv[1]?.endsWith('garden-year.mjs')) {
  const [m = '20', d = '365', ...rest] = process.argv.slice(2);
  const springs = rest.map((s) => { const [x, y, l] = s.split(',').map(Number); return { x, y, rate: l / 1000 }; });
  const line = (g, sec) => {
    const s = g.summary();
    console.log(`${calendar(Math.min(g.time, YEAR - 1)).label}  計算 ${sec.toFixed(1)} 秒  掘れた ${(s.cut * 1000).toFixed(0)} L  積もった ${(s.fill * 1000).toFixed(0)} L  出ていった ${(s.lost * 1000).toFixed(0)} L  いちばん深い ${(-s.deepest * 100).toFixed(1)} cm`);
  };
  const { garden: g, seconds } = runGarden({ morph: +m, days: +d, springs, rainMost: process.env.RAIN ? +process.env.RAIN : undefined, report: line });
  line(g, seconds);
  const w = g.waterLedger(), sum = w.soaked + w.evaporated + w.out + w.left;
  console.log(`水の収支（水の計算が流した量）: 入った ${(w.rain + w.spring).toFixed(4)} m³ / しみ込み・蒸発・流出・残り ${sum.toFixed(4)} m³`);
  console.log(`1年を15分で回すのに要る速さ ${(YEAR / 900).toFixed(0)} 倍 / この計算 ${(g.time / seconds).toFixed(0)} 倍`);
}
