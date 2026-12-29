// 谷を長い時間回して、計算の速さ・壊れていないか（数でない値、粒の収支）・地形の移り変わりを、間隔ごとに1行で書き出す。
//   node tools/long-run.mjs [地層] [洪水の年数] [間隔（洪水の年数）]
//   地層は linked-scenes.js の ROCKS（layers, tilted, caprock, even）
//   FLOOD=0.1 で洪水の割合（暦の年数 = 洪水の年数 ÷ 割合）、RH=3000 で岩の早回し、SUPPLY で送る砂利（m³/秒）
//   SAVE=out/run で、間隔ごとに岩と地面の高さを out/run_年.json に書き出す
import { writeFileSync } from 'node:fs';
import { createValley } from '../src/linked-scenes.js';

const YEAR = 3.156e7;
const rock = process.argv[2] ?? 'caprock', years = Number(process.argv[3] ?? 1000), every = Number(process.argv[4] ?? 50);
const v = createValley({ rock, rockHaste: Number(process.env.RH ?? 3000), flow: 40, supply: Number(process.env.SUPPLY ?? 0.05), flood: Number(process.env.FLOOD ?? 1) });
const { water: w, sediment: s, world, nx, ny } = v, St = world.strata;
/** 断面 y でいちばん低い岩の高さと、その列 */
const floor = (y) => { let a = Infinity, at = 0; for (let x = 0; x < nx; x++) { const z = s.rock[w.at(x, y)]; if (z < a) { a = z; at = x; } } return [a, at]; };
/** 断面 y で、谷底から高さ 5 m までの幅（m） */
const width = (y) => { const [a] = floor(y); let c = 0; for (let x = 0; x < nx; x++) if (s.rock[w.at(x, y)] < a + 5) c++; return c * w.dx; };
const grid = (a) => Array.from({ length: nx * ny }, (_, k) => Math.round(a[w.at(k % nx, (k / nx) | 0)] * 100) / 100);
const begin = performance.now();
let steps = 0, slowest = 1;
console.log('洪水の年数 暦の年数 計算時間 刻み 早回しの最小 数でない値 岩の高さ 堆積物(平均/最大) 粒の収支のずれ(砂利,砂,泥) 谷底の高さ(y5,30,60,90,105,115,130,138) 谷の幅(y30/90/130) 硬い層が残るいちばん下流 大岩');
for (let t = every; t <= years; t += every) {
  while (world.time < t * YEAR) { s.step(); steps++; slowest = Math.min(slowest, world.slowed); }
  let bad = 0, low = Infinity, high = -Infinity, loose = 0, most = 0;
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const i = w.at(x, y), z = s.rock[i], L = s.loose(i);
    if (!Number.isFinite(z) || !Number.isFinite(w.h[i])) bad++;
    low = Math.min(low, z); high = Math.max(high, z); loose += L; most = Math.max(most, L);
  }
  const off = world.ledger().map((l) => ((l.bed + l.water + l.out - (l.fed + l.made + l.gained - l.worn)) / Math.max(1, l.fed + l.made + l.gained - l.worn)).toExponential(0));
  let lip = -1;
  for (let y = 0; y < ny; y++) { const [z, x] = floor(y); if (St.rockAt(x, y, z - 0.05).tensile > 4e6) lip = y; }
  const profile = [5, 30, 60, 90, 105, 115, 130, 138].map((y) => floor(y)[0].toFixed(1)).join(' ');
  const minutes = (performance.now() - begin) / 60000;
  console.log(`${t} ${(world.date / YEAR).toFixed(0)} ${minutes.toFixed(1)}分 ${steps} ${slowest.toFixed(3)} ${bad} ${low.toFixed(1)}〜${high.toFixed(1)} m ${(loose / (nx * ny)).toFixed(2)}/${most.toFixed(1)} m ${off.join(',')} ${profile} ${[30, 90, 130].map(width).join('/')} m ${lip >= 0 ? `y${lip}` : 'なし'} ${v.boulders ? `${(v.boulders.stock() / 1e3).toFixed(1)}千m³` : '-'}`);
  slowest = 1;
  if (process.env.SAVE) writeFileSync(`${process.env.SAVE}_${t}.json`, JSON.stringify({ floodYears: t, years: world.date / YEAR, nx, ny, dx: w.dx, rock: grid(s.rock), ground: grid(w.z) }));
}
