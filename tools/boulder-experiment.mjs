// 塊のはがれ（pluck.js）と大岩（boulders.js）が、谷と滝をどう変えるかを、川筋に沿った断面で書き出す。
//   node tools/boulder-experiment.mjs [地層] [年] [書き出す間隔（年）] [断面の始まり] [断面の終わり]
//   FLOW=120 で水量（m³/秒）、SUPPLY=0.05 で砂利（m³/秒）、PLUCK=0 / BOULDERS=0 / SLOPES=0 で計算を外す
import { createValley } from '../src/linked-scenes.js';
import { SIZES } from '../src/boulders.js';

const YEAR = 3.156e7;
const rock = process.argv[2] ?? 'caprock', years = Number(process.argv[3] ?? 40), every = Number(process.argv[4] ?? 10);
const from = Number(process.argv[5] ?? 96), to = Number(process.argv[6] ?? 124);
const off = (key) => (process.env[key] === '0' ? null : {});
const v = createValley({ rock, rockHaste: 3000, flow: Number(process.env.FLOW ?? 40), supply: Number(process.env.SUPPLY ?? 0.05), slopes: off('SLOPES'), pluck: off('PLUCK'), boulders: off('BOULDERS') });
const { water: w, sediment: s, world, nx } = v, St = world.strata, P = v.pluck, O = v.boulders;
const t0 = Date.now();
for (let next = every; next <= years; next += every) {
  while (world.time < next * YEAR) s.step();
  console.log(`\n=== ${next}年（${((Date.now() - t0) / 1000).toFixed(0)}秒）はがれ ${P?.rows ?? 0}列 ${((P?.removed ?? 0) / 1e3).toFixed(2)}千m³` +
    (P ? ` [${[...P.byRock].map(([r, a]) => `${r.name} ${(a / 1e3).toFixed(2)}`).join(', ')}]` : '') +
    (O ? `｜大岩 入った ${(O.entered / 1e3).toFixed(2)} 残り ${(O.stock() / 1e3).toFixed(2)} [${O.stock(true).map((a) => (a / 1e3).toFixed(2)).join('/')}] 出た ${(O.exited / 1e3).toFixed(2)} 欠け ${(O.worn / 1e3).toFixed(2)} 千m³ 動いた最大 ${O.biggest} m` : '') +
    `｜滝 裏の崩れ ${v.falls?.falls ?? 0}回 マスごと ${v.falls?.retreats ?? 0}回`);
  console.log('  y  列  岩の高さ 川底  水深 硬い層  大岩m³(最大m) はがれ頻度/年');
  for (let y = from; y <= to; y++) {
    let x = 0, low = Infinity;
    for (let a = 0; a < nx; a++) { const i = w.at(a, y); if (w.z[i] < low) { low = w.z[i]; x = a; } }
    const i = w.at(x, y);
    let cap = 0;
    for (let e = s.rock[i] - 0.05; e > s.rock[i] - 20; e -= 0.1) { if (St.rockAt(x, y, e).tensile > 4e6) cap += 0.1; else if (cap > 0) break; }
    const b = O ? O.at(i) : { volume: 0, biggest: 0 };
    let rate = 0; if (P) for (let a = 0; a < nx; a++) rate = Math.max(rate, P.rate[w.at(a, y)]);
    console.log(`${String(y).padStart(3)} ${String(x).padStart(3)} ${s.rock[i].toFixed(2).padStart(7)} ${w.z[i].toFixed(2).padStart(6)} ${w.h[i].toFixed(2).padStart(5)} ${cap.toFixed(1).padStart(5)} ${b.volume.toFixed(0).padStart(7)}(${b.biggest}) ${rate ? rate.toExponential(1) : '-'}`);
  }
}
