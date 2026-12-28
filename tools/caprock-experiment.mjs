// 硬い層の形を変えて、滝の縁に硬い層がどれだけ残るか、滝がどう下がるかを4年ごとに書き出す。
//   node tools/caprock-experiment.mjs [地層] [年] [送る砂利]
//   地層は linked-scenes.js の ROCKS（layers, tilted, caprock, even）。DIP=-0.01 などを付けると、その傾きの「硬い層をはさむ」地層
//   EVERY=40 で書き出す間隔（年）、WEATHER=10 で岩の風化を10倍速く、SLOPES=0 で斜面と雨の計算を外す
import { createValley, ROCKS, sandwich, WEATHER } from '../src/linked-scenes.js';

const YEAR = 3.156e7;
const rock = process.env.DIP ? 'custom' : process.argv[2] ?? 'layers', years = Number(process.argv[3] ?? 40), supply = Number(process.argv[4] ?? 0.05);
if (process.env.DIP) ROCKS.custom = { strata: (g) => sandwich(Number(process.env.DIP), g) };
if (process.env.WEATHER) for (const r of Object.values(WEATHER)) r.weathering *= Number(process.env.WEATHER);
const v = createValley({ rock, supply, rockHaste: 3000, slopes: process.env.SLOPES === '0' ? null : {} });
const { water: w, sediment: s, world, nx, ny } = v, St = world.strata;
/** 断面 y でいちばん低い岩の高さと、その列 */
const floor = (y) => { let a = Infinity, at = 0; for (let x = 0; x < nx; x++) { const z = s.rock[w.at(x, y)]; if (z < a) { a = z; at = x; } } return [a, at]; };
console.log(`地層 ${rock}、砂利 ${supply} m³/s`);
for (let next = 0; next <= years; next += Number(process.env.EVERY ?? 4)) {
  while (world.time < next * YEAR) s.step();
  let best = 0, lip = 0;
  for (let y = 10; y < ny - 5; y++) { const d = floor(y)[0] - floor(y + 1)[0]; if (d > best) { best = d; lip = y; } }
  const [z, x] = floor(lip);
  let cap = 0; // 縁の柱で、岩の上面から下へ続く硬い岩の厚さ
  for (let e = z - 0.05; e > z - 20; e -= 0.1) { if (St.rockAt(x, lip, e).tensile > 4e6) cap += 0.1; else if (cap > 0) break; }
  const F = v.falls, S = v.slopes;
  let face = '';
  if (S) { // 縁のマスの、下流向きの崖の面のえぐれ
    const i = w.at(x, lip), f = i * 4 + 2;
    face = `｜斜面 面のえぐれ ${S.notch[f].toFixed(2)} m ひさし ${S.falls}回 風化 ${(S.weathered / 1e3).toFixed(1)}千m³ 面 ${(S.faced / 1e3).toFixed(2)}千m³ 雨で川へ ${(S.washed / 1e3).toFixed(2)}千m³`;
  }
  console.log(`${String(next).padStart(3)}年 縁 y${lip} 落差 ${best.toFixed(1)} m 縁の硬い層 ${cap.toFixed(1)} m｜裏の崩れ ${F.falls}回 ${(F.fallen / 1e3).toFixed(1)}千m³ マスごと崩れ ${F.retreats}回｜滝つぼの底 ${(F.removed / 1e3).toFixed(1)}千m³${face}`);
}
