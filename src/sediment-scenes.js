// 土砂の実験室で使う地形。どれも「岩盤の形、水、供給する土砂」だけを決め、できる形は指定しない。

import { Sediment } from './sediment.js';
import { Water } from './water.js';

/** 粒の種類。大きさは直径（m） */
export const GRAINS = [
  { name: '砂利', size: 0.03, label: '30 mm' },
  { name: '砂', size: 0.0005, label: '0.5 mm' },
  { name: '泥', size: 0.00003, label: '0.03 mm' },
];

const N = 88, DX = 16, MOUTH = 16; // 谷の出口の行
/** 地面のわずかな凹凸（m）。左右対称の流れに固まるのを防ぐ */
function bumps(x, y) {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return 0.3 * (v - Math.floor(v));
}
/** 幅 100 m ほどの谷が、山を切って下る。side は谷壁の高さ */
const valley = (x, y, floor, slope) => floor + (MOUTH - y) * DX * slope + Math.min(120, Math.max(0, Math.abs(x - N / 2 + 0.5) - 2.5) * 24);

export const SCENES = {
  fan: {
    name: '谷の出口の平野',
    note: '狭い谷から、ゆるく傾いた平野へ川が出る',
    level: null,
    bed: (x, y) => (y < MOUTH ? valley(x, y, 20, 0.02) : 20 - (y - MOUTH) * DX * 0.004) + bumps(x, y),
  },
  delta: {
    name: '谷の出口の湖',
    note: '同じ谷が、深さ10 mの湖へ注ぐ',
    level: 30,
    bed: (x, y) => (y < MOUTH ? valley(x, y, 29, 0.02) : Math.max(20, 29 - (y - MOUTH) * DX * 0.12)) + bumps(x, y),
  },
};

/** @param {{flow:number, supply:number, mix:number[], haste:number}} o flow は水量、supply は土砂の量（m³/秒）、mix は粒ごとの割合 */
export function createScene(id, { flow, supply, mix, haste, grains = GRAINS }) {
  const { bed, level } = SCENES[id];
  const rock = Float64Array.from({ length: N * N }, (_, i) => bed(i % N, (i / N) | 0));
  const wall = { type: 'wall' };
  const south = level === null ? { type: 'open' } : { type: 'fixed', depth: level - 20 };
  const side = level === null ? { type: 'open' } : wall;
  const water = new Water({ nx: N, ny: N, dx: DX, bed: rock, manning: 0.035, edges: { north: wall, south, west: side, east: side } });
  if (level !== null) water.fill((x, y, z) => (y >= MOUTH ? level - z : 0));
  const sediment = new Sediment(water, { grains, rock, haste });
  const cells = [0, 1, 2, 3, 4].map((k) => N / 2 - 2 + k - 0.5 | 0);
  water.setSources(cells.map((x) => ({ x, y: 1, rate: flow / cells.length, radius: 0.5 })));
  sediment.setFeed(cells.map((x) => ({ x, y: 1, rates: mix.map((m) => (m * supply) / cells.length) })));
  return { water, sediment, n: N, dx: DX, mouth: MOUTH };
}
