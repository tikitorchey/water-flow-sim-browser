// 広い範囲（山脈）の計算を長く回し、速さ・収支・地形の数字を間隔ごとに1行で書き出す。
//   node tools/range-experiment.mjs [年数] [刻み（年）] [間隔（年）]
//   G=1 で沈みやすさ、U=0.002 で隆起の速さ（m/年）、SAVE=out/r で間隔ごとに高さを書き出す
import { writeFileSync } from 'node:fs';
import { createRange } from '../src/range-scenes.js';
import { concavity, hack } from '../src/upland.js';

const years = Number(process.argv[2] ?? 200000), dt = Number(process.argv[3] ?? 500), every = Number(process.argv[4] ?? 20000);
const r = createRange({ settle: Number(process.env.G ?? 1), uplift: Number(process.env.U ?? 2e-3) });
const { nx, ny, dx } = r, inner = (i) => !r.fixed[i];
const vol = () => { let v = 0; for (let i = 0; i < r.z.length; i++) if (inner(i)) v += r.z[i]; return v * dx * dx; };
const v0 = vol();
console.log('年 計算(秒) 最高 平均 堆積物2m以上のマス% 堆積物平均 湖のマス 海へ出た土砂(m³/年) 収支のずれ θ ハック');
let begin = performance.now(), lastGone = 0;
for (let t = every; t <= years; t += every) {
  r.run(every, dt);
  r.route();
  let top = -Infinity, mean = 0, thick = 0, lake = 0, bad = 0;
  for (let i = 0; i < r.z.length; i++) {
    if (!inner(i)) continue;
    if (!Number.isFinite(r.z[i])) bad++;
    top = Math.max(top, r.z[i]); mean += r.z[i];
    if (r.soil[i] > 2) thick++;
    if (r.filled[i] > r.z[i] + 1e-3) lake++;
  }
  const cells = nx * (ny - 1);
  const off = (vol() - v0 - (r.lifted - r.gone)) / Math.max(1, r.lifted);
  const c = concavity(r, 50 * dx * dx), h = hack(r, 50 * dx * dx);
  console.log(`${t} ${((performance.now() - begin) / 1000).toFixed(1)} ${top.toFixed(0)} ${(mean / cells).toFixed(0)} ${(100 * thick / cells).toFixed(1)} ${(r.stored() / cells / dx / dx).toFixed(2)} ${lake} ${((r.gone - lastGone) / every).toExponential(2)} ${off.toExponential(1)} ${c.theta.toFixed(2)} ${h.toFixed(2)}${bad ? ' NaN' + bad : ''}`);
  lastGone = r.gone;
  if (process.env.SAVE) writeFileSync(`${process.env.SAVE}_${t}.json`, JSON.stringify({ t, nx, ny, dx, z: Array.from(r.z, (v) => Math.round(v * 10) / 10), soil: Array.from(r.soil, (v) => Math.round(v * 100) / 100) }));
}
