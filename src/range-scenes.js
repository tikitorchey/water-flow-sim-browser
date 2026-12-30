// 広い範囲（山脈）の場面。最初の形、地層、隆起の速さ、海面の高さだけを決め、できる形は指定しない。

import { HARD, JOINTS, SOFT, WEATHER } from './linked-scenes.js';
import { hydraulics, Range } from './range.js';
import { Strata } from './strata.js';

const dice = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

/** なめらかな凹凸（m）。波長 300 m〜数 km の波を重ねる */
function waves(seed, count = 10) {
  const random = dice(seed), list = Array.from({ length: count }, (_, k) => [random() * 6.3, random() * 6.3, 2e-3 * (k + 1) * (0.5 + random()), 1 / (k + 1)]);
  return (x, y) => list.reduce((sum, [turn, start, often, tall]) => sum + tall * Math.sin((x * Math.cos(turn) + y * Math.sin(turn)) * often + start), 0);
}

/**
 * 軟らかい岩（泥岩ほど）と硬い岩（砂岩ほど）が交互に重なる地層。北へ傾く（南ほど古い層が出る）。
 * 位置は m で引く（dx = 1）
 */
export function folded({ soft = 120, hard = 50, dip = -0.04 } = {}) {
  const rocks = {
    soft: { name: '泥岩', tensile: SOFT, gsi: 50, ...WEATHER.soft, ...JOINTS.soft },
    hard: { name: '砂岩', tensile: HARD, gsi: 50, ...WEATHER.hard, ...JOINTS.hard },
  };
  const layers = [];
  for (let k = 0; k < 40; k++) layers.push(['soft', soft], ['hard', hard]);
  layers.push(['soft', 1]);
  return new Strata({ rocks, layers, base: -3000, dip: [0, dip], dx: 1 });
}

/** 場面の設定の初期値 */
export const RANGE = {
  nx: 160, ny: 112, dx: 160, // 25.6 km × 17.9 km
  uplift: 2e-3, // 山の中ほどの隆起（m/年）。日本の山地で 1〜4 mm/年ほど
  coast: 0.82, // 北の縁から何割の所まで隆起するか（その先は平野と海岸）
  taper: 0.5, // 隆起の帯のうち、北から何割までが同じ速さか（その先は0へ向かってなめらかに遅くなる）。1 なら帯の終わりまで同じ速さ
  rain: 1.5, runoff: 0.65, // 年1.5 m の雨のうち65%が川へ（slopes.js と同じ）
  flood: 0.1, // 洪水の割合（world.js）。川の式の「水が流れている時間の割合」と同じもの
};

/**
 * 南が海、北・東・西が壁の山地。隆起は北の縁（山の背）で強く、海岸へ向かって0になる。
 * @param {object} [o] RANGE の値を上書きする。base は海面の高さ（数か、年の関数）
 */
export function createRange(o = {}) {
  const { nx, ny, dx, uplift, coast, taper, rain, runoff, flood, seed = 7, base = 0, strata = folded(), settle = 1, height } = { ...RANGE, ...o };
  const bump = waves(seed);
  const ground = height ?? Float64Array.from({ length: nx * ny }, (_, i) => {
    const x = (i % nx) * dx, y = ((i / nx) | 0) * dx;
    return 5 + 20 * (1 - y / (ny * dx)) + 0.5 * bump(x, y) + 0.2 * dice(seed + i)();
  });
  // 北の縁（山の背）から taper までは同じ速さ、その先は海岸へ向かってなめらかに0になる。下流ほど隆起が遅いので、川がせき止められることはない
  const rise = Float64Array.from({ length: nx * ny }, (_, i) => {
    const t = ((i / nx) | 0) / (ny - 1) / coast; // 0 = 北の縁、1 = 隆起の帯の終わり
    return t >= 1 ? 0 : t <= taper ? uplift : uplift * Math.cos(((t - taper) / (1 - taper)) * Math.PI * 0.5) ** 2;
  });
  const { K, m, n } = hydraulics({ runoff: rain * runoff, wet: flood });
  return new Range({
    nx, ny, dx, height: ground, K, m, n, strata, uplift: rise, base,
    creep: 0.01, steepest: 0.9, settle,
    edges: { north: 'wall', west: 'wall', east: 'wall', south: 'outlet' },
  });
}
