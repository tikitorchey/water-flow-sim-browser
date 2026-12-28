// 斜面と雨の計算を入れた谷と入れない谷の、横断面の形と土の厚さを比べる。
//   node tools/slopes-experiment.mjs [地層] [年] [断面 y]
//   SLOPES=0 で斜面と雨の計算を外す。WEATHER=10 で岩の風化を10倍速く
import { createValley, WEATHER } from '../src/linked-scenes.js';

const YEAR = 3.156e7;
const rock = process.argv[2] ?? 'layers', years = Number(process.argv[3] ?? 100), at = Number(process.argv[4] ?? 60);
if (process.env.WEATHER) for (const r of Object.values(WEATHER)) r.weathering *= Number(process.env.WEATHER);
const v = createValley({ rock, rockHaste: 3000, slopes: process.env.SLOPES === '0' ? null : {} });
const { water: w, sediment: s, nx, world } = v, St = world.strata;
const start = Array.from({ length: nx }, (_, x) => w.z[w.at(x, at)]);
const every = Number(process.env.EVERY ?? years / 4);
console.log(`地層 ${rock}、断面 y${at}、斜面と雨 ${v.slopes ? 'あり' : 'なし'}`);
for (let next = every; next <= years + 1e-9; next += every) {
  while (world.time < next * YEAR) s.step();
  const row = [];
  for (let x = 0; x < nx; x++) {
    const i = w.at(x, at), soil = w.z[i] - s.rock[i], hard = St.rockAt(x, at, s.rock[i] - 0.01).tensile > 4e6;
    row.push(`${(w.z[i] - start[x]).toFixed(1)}${hard ? '*' : ''}${w.h[i] > 0.05 ? '~' : soil > 0.05 ? `(${soil.toFixed(1)})` : ''}`);
  }
  // 谷の上の縁: 最初より 1 m 以上低くなった列の幅
  let wide = 0; for (let x = 0; x < nx; x++) if (w.z[w.at(x, at)] < start[x] - 1) wide++;
  let soil = 0, cells = 0; for (let x = 0; x < nx; x++) { const i = w.at(x, at); if (w.h[i] <= 0.05 && Math.abs(w.z[i] - start[x]) < 1) { soil += w.z[i] - s.rock[i]; cells++; } }
  const S = v.slopes, W = v.walls;
  console.log(`${String(next).padStart(4)}年 谷の上の幅 ${(wide * w.dx).toFixed(0)} m 台地の土 ${(soil / Math.max(1, cells)).toFixed(2)} m｜壁 欠け ${(W.chipped / 1e3).toFixed(1)}千m³ 落ち ${W.falls}回 大崩れ ${W.slips.length}回${S ? `｜斜面 風化 ${(S.weathered / 1e3).toFixed(1)}千m³ 崖の面 ${(S.faced / 1e3).toFixed(2)}千m³ ひさし ${S.falls}回 ずり落ちで川へ ${S.crept.toFixed(0)} m³ 雨で川へ ${S.washed.toFixed(0)} m³` : ''}`);
  console.log('   高さの変化(m) *硬い岩 ~水 (土の厚さ): ' + row.slice(8, 32).join(' '));
}
