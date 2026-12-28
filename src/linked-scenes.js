// 水・土砂・岩をつないだ実験室の地形。どれも「岩の形と硬さ、水、送る土砂」だけを決め、できる形は指定しない。

import { Bedrock } from './bedrock.js';
import { Falls } from './falls.js';
import { Sediment } from './sediment.js';
import { Walls } from './walls.js';
import { Water } from './water.js';

/** 粒の種類。大きさは直径（m）。泥は、削れた岩と欠けた砂利の行き先にもなる */
export const GRAINS = [
  { name: '砂利', size: 0.03, label: '30 mm' },
  { name: '砂', size: 0.0005, label: '0.5 mm' },
  { name: '泥', size: 0.00003, label: '0.03 mm' },
];

/** 岩の引張強度（Pa）。泥岩ほどの軟らかい岩と、砂岩ほどの硬い岩 */
export const SOFT = 2e6, HARD = 8e6;

const NX = 40, NY = 140, DX = 8;
const TOP = 60, SLOPE = 0.02; // 台地の上流端の高さ（m）と傾き
/** 硬い層の下面と上面の高さ（m） */
export const LAYER = [44, 50];

export const ROCKS = {
  layers: { name: '硬い層をはさむ', note: `高さ${LAYER[0]}〜${LAYER[1]} mに硬い層`, strength: (x, y, z) => (z >= LAYER[0] && z < LAYER[1] ? HARD : SOFT) },
  even: { name: '均質', note: '全体が軟らかい岩', strength: () => SOFT },
};

/** 地面のわずかな凹凸（m）。左右対称の流れに固まるのを防ぐ */
function bumps(x, y) {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return 0.05 * (v - Math.floor(v));
}

/** 傾いた台地に、浅いくぼみの筋がついている。水はここから流れ始める */
export const surface = (x, y) => TOP - y * DX * SLOPE + Math.min(6, Math.abs(x - NX / 2 + 0.5) * 0.4) + bumps(x, y);

/**
 * @param {object} o
 * @param {keyof ROCKS} o.rock 岩の種類
 * @param {number} o.flow 水量（m³/秒）
 * @param {number} o.supply 送る砂利（m³/秒）。砂は同じ量、泥はその半分を送る
 * @param {number} [o.haste] 土砂の早回し
 * @param {number} [o.rockHaste] 岩だけにかける、さらなる早回し
 * @param {object|null} [o.walls] 谷の壁の計算（walls.js）の設定。null なら壁は崩れない（0.0.2 と同じ）
 * @param {object|null} [o.falls] 滝と滝つぼの計算（falls.js）の設定。null なら水は宙に飛ばない（0.0.3 と同じ）
 */
export function createValley({ rock = 'layers', flow = 40, supply = 0.05, haste = 20, rockHaste = 2000, toughness, walls = {}, falls = {} } = {}) {
  const bed = Float64Array.from({ length: NX * NY }, (_, i) => surface(i % NX, (i / NX) | 0));
  const wall = { type: 'wall' };
  const water = new Water({ nx: NX, ny: NY, dx: DX, bed, manning: 0.035, edges: { north: wall, west: wall, east: wall, south: { type: 'open' } } });
  const sediment = new Sediment(water, { grains: GRAINS, rock: bed, haste });
  const bedrock = new Bedrock(sediment, { strength: ROCKS[rock].strength, haste: rockHaste, toughness });
  // 割れ目の多さは、谷の壁と滝の裏の壁で同じにする
  const drops = falls ? new Falls(bedrock, { gsi: walls?.gsi, ...falls }) : null;
  const sides = walls ? new Walls(bedrock, walls) : null;
  const cells = [-1, 0, 1].map((k) => NX / 2 + k - 0.5 | 0);
  water.setSources(cells.map((x) => ({ x, y: 1, rate: flow / cells.length, radius: 0.5 })));
  const mix = [1, 1, 0.5];
  sediment.setFeed(cells.map((x) => ({ x, y: 1, rates: mix.map((m) => (m * supply) / cells.length) })));
  return { water, sediment, bedrock, falls: drops, walls: sides, nx: NX, ny: NY, dx: DX };
}
