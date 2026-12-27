// 水槽で滝つぼを掘った実験（Scheingross, Lo & Lamb, 2017）と同じ条件で計算する。
//   node tools/pool-experiment.mjs [1|2] [岩が進む速さ m/s] [マスの大きさ m] [終わりの時刻 h]
import { createPool } from '../src/detail-scenes.js';
import { POOL_RUNS } from '../src/detail-benchmarks.js';

const [id = 1, pace = 3e-4, dx = 0.0025, until] = process.argv.slice(2).map(Number), run = POOL_RUNS[id - 1];
const g = createPool({ ...run.setup, dx, pace }), t0 = Date.now();
console.log('時刻h  深さcm（実験） 砂利の面cm（実験） 平均半径cm（実験）  早回し 粒数');
for (const [hours, depth, sand, radius] of run.measured) {
  if (until && hours > until) break;
  while (g.age < hours * 3600) { g.sand = 0; if (run.more && g.age > run.more[0] * 3600) g.feed = run.more[1] / 2650; g.step(); }
  const s = g.shape(), c = (v) => (v * 100).toFixed(1).padStart(5);
  console.log(hours.toFixed(2).padStart(6), c(s.depth), `(${depth})`.padEnd(7), c(s.sand), `(${sand ?? '-'})`.padEnd(7), c(s.radius), `(${radius})`.padEnd(6), g.haste.toFixed(0).padStart(6), String(g.count).padStart(6), `${((Date.now() - t0) / 1000).toFixed(0)}s sim${g.time.toFixed(0)}s`);
}
