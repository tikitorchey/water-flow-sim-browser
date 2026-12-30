// 山脈を下ごしらえしてから、海岸近くの大きな川に細かいマスの窓を入れ、海面の上下を与える。
// 窓の中の谷の断面と、粗い計算の川の縦の形を、間隔ごとに書き出す。
//   node tools/nest-experiment.mjs [年数] [間隔（年）]
//   SPIN=300000 下ごしらえの年数、ROWS=4 窓の行数（窓は海岸のすぐ北に置く）、FALL=60 海面の下がる量（m）、
//   COAST=1.01 と TAPER=1 で隆起の帯（range-scenes.js。既定は山が海岸まで同じ速さで隆起する）、SAVE=dir で窓の高さを書き出す
import { writeFileSync } from 'node:fs';
import { Nest } from '../src/nest.js';
import { createRange } from '../src/range-scenes.js';

const years = Number(process.argv[2] ?? 8000), every = Number(process.argv[3] ?? 500);
const spin = Number(process.env.SPIN ?? 300000), rows = Number(process.env.ROWS ?? 4), fall = Number(process.env.FALL ?? 60);
// 海面: 500年動かず、2000年で fall m 下がり、そのまま
const sea = (t) => (t < 500 ? 0 : t < 2500 ? (-fall * (t - 500)) / 2000 : -fall);
const r = createRange({ coast: Number(process.env.COAST ?? 1.01), taper: Number(process.env.TAPER ?? 1) });
r.run(spin, 500);
r.route();
const { nx, ny } = r, Y = ny - 1 - rows;
let x0 = 2, most = 0;
for (let x = 2; x < nx - 3; x++) { const i = (Y + rows - 1) * nx + x; if (r.area[i] > most) { most = r.area[i]; x0 = x; } }
const t0 = r.time;
r.base = (t) => sea(t - t0);
const nest = new Nest(r, { x0: x0 - 1, y0: Y, cols: 3, rows, interval: 100 });
const { water: w, sediment: s } = nest.patch;
console.log(`下ごしらえ ${spin} 年、窓 x${x0 - 1}〜${x0 + 1} y${Y}〜${Y + rows - 1}（細かいマス ${nest.nx}×${nest.ny}、${nest.dx} m）、集水面積 ${(most / 1e6).toFixed(0)} km²`);
/** 窓の断面 y で、いちばん低い地面と岩、堆積物の厚さ、谷底から高さ 3 m までの幅 */
const cut = (y) => {
  let lo = Infinity, at = 0;
  for (let x = 1; x < nest.nx - 1; x++) { const z = w.z[w.at(x, y)]; if (z < lo) { lo = z; at = x; } }
  let width = 0; for (let x = 1; x < nest.nx - 1; x++) if (w.z[w.at(x, y)] < lo + 3) width++;
  return `${lo.toFixed(1)}/${s.rock[w.at(at, y)].toFixed(1)}/${width * nest.dx}`;
};
/** 断面 y の地面の高さを左から右へ（4マスおき） */
const profile = (y) => Array.from({ length: Math.floor(nest.nx / 4) }, (_, k) => w.z[w.at(k * 4 + 2, y)].toFixed(0)).join(',');
const CUTS = [5, 20, 40, 60, 75].map((f) => Math.round((f / 80) * (nest.ny - 1)));
console.log(`年 海面 計算(分) 入る水(m³/s) 入る土砂(m³/年) 足りない分(m³) | 窓の断面 y${CUTS.join(',')}: 谷底の地面/岩/幅(m) | 窓の上流の粗い川 | 断面y${CUTS[2]}`);
const begin = performance.now();
const below = () => [Y - 6, Y - 3, Y - 1].map((y) => { let lo = Infinity; for (let x = x0 - 3; x <= x0 + 3; x++) lo = Math.min(lo, r.z[y * nx + x]); return lo.toFixed(1); }).join(' ');
for (let t = 0; t <= years; t += every) {
  if (t > 0) nest.run(every);
  const e = nest.entering ?? { water: 0, sand: 0 };
  console.log(`${t} ${sea(t).toFixed(0)} ${((performance.now() - begin) / 60000).toFixed(1)} ${e.water.toFixed(1)} ${e.sand.toExponential(1)} ${nest.short.toExponential(1)} | ${CUTS.map(cut).join(' ')} | ${below()} | ${profile(CUTS[2])}`);
  if (process.env.SAVE) writeFileSync(`${process.env.SAVE}/nest_${t}.json`, JSON.stringify({ t, sea: sea(t), nx: nest.nx, ny: nest.ny, dx: nest.dx, ground: Array.from({ length: nest.nx * nest.ny }, (_, k) => Math.round(w.z[w.at(k % nest.nx, (k / nest.nx) | 0)] * 100) / 100), rock: Array.from({ length: nest.nx * nest.ny }, (_, k) => Math.round(s.rock[w.at(k % nest.nx, (k / nest.nx) | 0)] * 100) / 100) }));
}
