// 実際の谷・川・流域と、計算でできた形との比較。係数は、できた形に合わせて調整していない。
//   node tools/slope-reality.mjs valleys | rivers | basins
// 実験室（slope-lab.html）の表の数値は、このスクリプトの出力。

import { gravelRiver, Reach, River, strickler } from '../src/bank.js';
import { createUpland } from '../src/slope-scenes.js';
import { concavity, hack, Upland } from '../src/upland.js';

const dice = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

/** Perron, Kirchner & Dietrich（2009, Nature 460, 502）の表1。D/K と m は谷の間隔とは別に、地形の曲率と勾配から求められた値 */
const VALLEYS = [
  { name: 'Dragon’s Back', ratio: 12, m: 0.42, spacing: 30 },
  { name: 'Point of the Mountain', ratio: 26, m: 0.31, spacing: 54 },
  { name: 'Napa Valley', ratio: 86, m: 0.35, spacing: 128 },
  { name: 'Gabilan Mesa', ratio: 124, m: 0.35, spacing: 163 },
  { name: 'Eaton Hollow', ratio: 802, m: 0.37, spacing: 321 },
];

/** 細長い台地の両側に刻まれる谷の、平均の間隔（m） */
function valleySpacing({ ratio, m }, { fine = 2, seed = 1 } = {}) {
  const random = dice(seed), size = ratio ** (1 / (2 * m + 1)), dx = size / fine, nx = 60 * fine, ny = 30 * fine + 1, creep = 0.01, age = size ** 2 / creep;
  const u = new Upland({ nx, ny, dx, height: Float64Array.from({ length: nx * ny }, () => random() * 0.01 * size), K: creep / ratio, m, creep, uplift: 1e-4, edges: { west: 'wrap', east: 'wrap' } });
  u.run(age * 40, age / 40);
  const count = [0.2, 0.3, 0.7, 0.8].map((f) => {
    const y = Math.round((ny - 1) * f), z = (x) => u.z[y * nx + ((x + nx) % nx)];
    let n = 0;
    for (let x = 0; x < nx; x++) if (z(x) < z(x + 1) && z(x) <= z(x - 1)) n++;
    return n;
  });
  return (nx * dx) / (count.reduce((a, b) => a + b) / count.length);
}

/** 溝から始めた砂利の川が、岸を削って落ち着く幅（m） */
function riverWidth(flow, grain, cells = 20) {
  const real = gravelRiver(flow, grain), nx = 3, ny = cells * 2, dx = real.width / cells, start = real.width * 0.4, top = 3 * real.depth;
  const shape = (y) => Math.min(top, Math.max(0, (Math.abs((y + 0.5 - ny / 2) * dx) - start / 2) * 0.5));
  const bed = Float64Array.from({ length: nx * ny }, (_, i) => (nx - (i % nx)) * dx * real.slope + shape((i / nx) | 0));
  const w = new Reach({ nx, ny, dx, bed, manning: strickler(grain), slope: real.slope, flow });
  w.fill((x, y) => Math.max(0, real.depth - shape(y)), () => 1.5);
  const r = new River(w, { grain, haste: 50 });
  let last = 0;
  for (let k = 0; k < 40; k++) {
    for (let s = 0; s < 1500; s++) r.step();
    const width = r.width();
    if (k > 4 && r.jump < 1e-5 && width === last) break;
    last = width;
  }
  return { width: last, real: real.width };
}

const what = process.argv[2];
if (what === 'valleys') {
  const only = process.argv[3];
  for (const v of VALLEYS) {
    if (only && !v.name.startsWith(only)) continue;
    const runs = [1, 2].map((seed) => valleySpacing(v, { seed })), got = (runs[0] + runs[1]) / 2;
    console.log(`${v.name}\t実際 ${v.spacing} m\t計算 ${got.toFixed(0)} m（${runs.map((r) => r.toFixed(0)).join('、')}）\t${(got / v.spacing).toFixed(2)}倍`);
  }
} else if (what === 'rivers') {
  for (const [flow, grain] of [[10, 0.03], [30, 0.05], [100, 0.03], [100, 0.06], [300, 0.05], [1000, 0.06], [3000, 0.1]]) {
    if (process.argv[3] && +process.argv[3] !== flow) continue;
    const { width, real } = riverWidth(flow, grain);
    console.log(`水量 ${flow} m³/s\t粒径 ${grain * 1000} mm\t実際の川の傾向 ${real.toFixed(1)} m\t計算 ${width.toFixed(1)} m\t${(width / real).toFixed(2)}倍`);
  }
} else if (what === 'basins') {
  for (const runoff of [0.5, 1, 3]) {
    for (const seed of [1, 2]) {
      if (process.argv[3] && (+process.argv[3] !== runoff || +process.argv[4] !== seed)) continue;
      const u = createUpland({ runoff, uplift: 5e-4, seed });
      u.run(3e6, 1000);
      console.log(`雨 ${runoff} m/年\t種 ${seed}\tθ ${concavity(u, 5e5).theta.toFixed(2)}\tハック ${hack(u, 1e5).toFixed(2)}\t最高 ${Math.max(...u.z).toFixed(0)} m`);
    }
  }
} else console.log('valleys / rivers / basins のどれかを指定してください');
