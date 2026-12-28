// 扇状地の水槽実験（Whipple et al., 1998）と同じ条件で計算し、扇の勾配を比べる。
//   node tools/fan-experiment.mjs [水量 cm³/s] [粒径 µm] [実験の勾配]
// 引数を省くと全条件を順に計算する（1条件で25秒ほど）。
// 係数は実験に合わせて調整していない。粗さは粒径だけから決める（Strickler の式）。
//
// 実験: 半径2.1 mの四分円の水槽の角から、水と砂を一定量で送る。外周の高さは埋まる速さに合わせて上げる。

import { bedload, CRITICAL, fallSpeed, grip, QUARTZ, Sediment, suspended } from '../src/sediment.js';
import { GRAVITY as g, VISCOSITY, Water } from '../src/water.js';

export const RUNS = [
  [475, 160, 0.052], [230, 160, 0.082], [120, 160, 0.124],
  [465, 270, 0.055], [230, 270, 0.087], [120, 270, 0.130],
  [465, 460, 0.058], [230, 460, 0.086], [120, 460, 0.125],
  [230, 550, 0.100],
];

export function fanSlope(flow, micron, { dx = 0.07, haste = 24, until = 80000, start = 0.1, viscosity } = {}) {
  const radius = 2.1, n = Math.ceil(radius / dx) + 1, supply = 7.55e-6, size = micron * 1e-6, wall = { type: 'wall' };
  const far = (x, y) => Math.hypot(x + 0.5, y + 0.5) * dx, flat = new Float64Array(n * n);
  const w = new Water({ nx: n, ny: n, dx, manning: size ** (1 / 6) / 21.1, viscosity, bed: flat, edges: { west: wall, north: wall } });
  const s = new Sediment(w, { grains: [{ size }], rock: flat, haste, mixing: 0.005 });
  // 平らな所から始めると、勾配が落ち着く前に終わってしまう。はじめから勾配 start の扇を置く
  s.cover((x, y) => start * (radius - far(x, y)), [1]);
  w.rain[w.at(0, 0)] = (flow * 1e-6) / dx ** 2;
  s.setFeed([{ x: 0, y: 0, rates: [supply] }]);
  const rim = [], cells = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) (far(x, y) < radius ? cells : rim).push([w.at(x, y), far(x, y)]);
  const rise = supply / (cells.length * dx * dx) / s.solid;
  s.outlets = new Map(); // 外周の水と砂は、下で取り除く
  const slope = () => { // 半径の 1/4 から 3/4 までに直線を当てはめる
    const mid = cells.filter(([, r]) => r > radius / 4 && r < radius * 0.75), m = mid.length;
    const r0 = mid.reduce((a, [, r]) => a + r, 0) / m, z0 = mid.reduce((a, [i]) => a + w.z[i], 0) / m;
    return -mid.reduce((a, [i, r]) => a + (r - r0) * (w.z[i] - z0), 0) / mid.reduce((a, [, r]) => a + (r - r0) ** 2, 0);
  };
  let sum = 0, count = 0;
  while (s.age < until) {
    s.step();
    for (const [i] of rim) {
      for (const f of [s.top, s.deep, s.load]) f[0][i] = 0;
      w.h[i] = w.hu[i] = w.hv[i] = 0;
      w.z[i] = s.rock[i] = s.age * rise;
    }
    if (s.age > until / 2 && w.steps % 200 === 0) { sum += slope(); count++; }
  }
  return sum / count;
}

/**
 * 川筋の幅を実験に合わせたときに、理論式から決まる勾配（格子を使わない）。
 * 幅は扇の幅の 0.247 倍（論文の表2）。扇の半ばで、供給した砂の 1 − (r/R)² が残っている所を見る。
 */
export function theorySlope(flow, micron, { share = 0.247, radius = 2.1 } = {}) {
  const d = micron * 1e-6, r = radius / 2, width = (share * Math.PI * r) / 2, q = (flow * 1e-6) / width, qs = (7.55e-6 * (1 - (r / radius) ** 2)) / width;
  const n = d ** (1 / 6) / 21.1, reynolds = (Math.sqrt(QUARTZ * g * d) * d / VISCOSITY) ** 0.6;
  const solve = (f, a, b) => { for (let k = 0; k < 80; k++) { const m = Math.sqrt(a * b); if (f(m)) a = m; else b = m; } return a; };
  const carried = (slope) => {
    const h = solve((h) => (3 * VISCOSITY * q) / h ** 2 + (g * n * n * q * q) / h ** (7 / 3) > g * h * slope, 1e-6, 1), stress = g * h * slope;
    return bedload(stress, d, QUARTZ, CRITICAL, grip(slope, 0.6)) + q * suspended(stress, fallSpeed(d), reynolds);
  };
  return solve((slope) => carried(slope) < qs, 1e-4, 0.5);
}

if (process.argv[1]?.endsWith('fan-experiment.mjs')) {
  const only = process.argv.slice(2).map(Number);
  for (const [flow, size, measured] of only.length ? [only] : RUNS) {
    console.log(`${flow} cm³/s, ${size} µm: 計算 ${fanSlope(flow, size).toFixed(3)} / 川筋の幅を合わせた理論 ${theorySlope(flow, size).toFixed(3)} / 実験 ${measured ?? '-'}`);
  }
}
