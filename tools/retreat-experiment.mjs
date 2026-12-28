// 硬い層が台地を覆う谷（caprock）で、滝の縁の位置・縁の硬い層・水が宙に飛ぶ高さを、間隔ごとに1行で書き出す。
//   node tools/retreat-experiment.mjs [年] [間隔（年）]
//   PLUCK=0 / BOULDERS=0 / SLOPES=0 で計算を外す。FLOW、SUPPLY で水量と砂利（m³/秒）
import { createValley } from '../src/linked-scenes.js';

const YEAR = 3.156e7, years = Number(process.argv[2] ?? 200), every = Number(process.argv[3] ?? 10);
const off = (key) => (process.env[key] === '0' ? null : {});
const v = createValley({ rock: 'caprock', rockHaste: 3000, flow: Number(process.env.FLOW ?? 40), supply: Number(process.env.SUPPLY ?? 0.05), slopes: off('SLOPES'), pluck: off('PLUCK'), boulders: off('BOULDERS') });
const { water: w, sediment: s, world, nx, ny } = v, St = world.strata, F = v.falls, P = v.pluck, O = v.boulders;
const hard = (x, y, z) => St.rockAt(x, y, z).tensile > 4e6;
console.log('年  縁(硬い層が残るいちばん下流の川筋) 縁の硬い層 宙に飛ぶ高さ(最大) 滝つぼの水深 その下の堆積物 大岩(残り/入った千m³) はがれ列');
for (let t = every; t <= years; t += every) {
  while (world.time < t * YEAR) s.step();
  // 川筋（各断面でいちばん低い地面）で、硬い層がまだ岩の上にある、いちばん下流の断面
  let lip = -1, lx = 0;
  for (let y = 0; y < ny; y++) {
    let low = Infinity, x = 0;
    for (let a = 0; a < nx; a++) { const i = w.at(a, y); if (w.z[i] < low) { low = w.z[i]; x = a; } }
    if (hard(x, y, s.rock[w.at(x, y)] - 0.05)) { lip = y; lx = x; }
  }
  const i = w.at(lx, lip);
  let cap = 0; for (let e = s.rock[i] - 0.05; e > s.rock[i] - 20 && hard(lx, lip, e); e -= 0.1) cap += 0.1;
  let drop = 0, at = -1; for (let k = 0; k < F.drop.length; k++) if (F.drop[k] > drop) { drop = F.drop[k]; at = k; }
  const j = at >= 0 && F.by[at] >= 0 ? F.by[at] : w.at(lx, Math.min(ny - 1, lip + 1));
  console.log(`${String(t).padStart(3)} y${lip} ${cap.toFixed(1)} m ${drop.toFixed(1)} m (y${at >= 0 ? ((at / w.stride) | 0) - 2 : '-'}) ${w.h[j].toFixed(1)} m ${s.loose(j).toFixed(1)} m ${O ? `${(O.stock() / 1e3).toFixed(1)}/${(O.entered / 1e3).toFixed(1)}` : '-'} ${P ? P.rows : '-'}`);
}
