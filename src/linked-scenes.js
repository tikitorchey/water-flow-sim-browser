// 水・土砂・岩をつないだ実験室の地形。どれも「岩の形と硬さ、水、送る土砂」だけを決め、できる形は指定しない。

import { Bedrock } from './bedrock.js';
import { Boulders } from './boulders.js';
import { Falls } from './falls.js';
import { Plucking } from './pluck.js';
import { Sediment } from './sediment.js';
import { Slopes } from './slopes.js';
import { Strata } from './strata.js';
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

/**
 * 風化のしやすさ（むき出しの岩の面が1年に下がる速さ、m/年）と、風化した岩がなる粒の割合（砂利・砂・泥）。
 * 硬い岩の崖は 0.02〜1.2 mm/年、平均 0.28 mm/年（Moore et al., 2009、40か所）。泥岩や頁岩は数 mm〜1 cm/年
 */
export const WEATHER = {
  soft: { weathering: 5e-3, regolith: [0.1, 0.3, 0.6] },
  hard: { weathering: 2e-4, regolith: [0.2, 0.6, 0.2] },
};
/**
 * 割れ目の間隔（joints: 塊の横の長さ、beds: 塊の高さ、m）と、割れ目の面の摩擦角（度）。仮の値。
 * 泥岩は細かく割れ、層も薄い。砂岩の層の厚さは 0.1〜1 m、縦の割れ目の間隔は数十 cm〜数 m のことが多い
 */
export const JOINTS = {
  soft: { joints: 0.3, beds: 0.15, friction: 30 },
  hard: { joints: 1.5, beds: 0.6, friction: 35 },
};
const softRock = (tensile, gsi) => ({ name: '軟らかい岩', tensile, gsi, ...WEATHER.soft, ...JOINTS.soft });
const hardRock = (tensile, gsi) => ({ name: '硬い岩', tensile, gsi, ...WEATHER.hard, ...JOINTS.hard });

const NX = 40, NY = 140, DX = 8;
const TOP = 60, SLOPE = 0.02; // 台地の上流端の高さ（m）と傾き
/** 硬い層の下面と上面の高さ（m） */
export const LAYER = [44, 50];

/** 層の傾きの基準にする断面。傾けても、この断面での硬い層の高さは LAYER のまま */
export const PIVOT = 81;

/**
 * 硬い層をはさむ地層。dip は層の南向き（下流向き）の勾配（m/m）。正なら層は下流ほど高く、上流へ向かって沈む。
 * 谷の台地は下流へ 2% 下がる（SLOPE）ので、dip = −0.02 なら層は台地の面と平行になる
 */
export function sandwich(dip = 0, gsi = 50, hard = HARD, soft = SOFT) {
  const lift = -PIVOT * DX * dip;
  return new Strata({
    rocks: { soft: softRock(soft, gsi), hard: hardRock(hard, gsi) },
    layers: [['soft', LAYER[0] + lift + 1000], ['hard', LAYER[1] - LAYER[0]], ['soft', 1]],
    base: -1000, dip: [0, dip], dx: DX,
  });
}

/** 硬い層が台地を覆う地層の、硬い層の厚さ（川筋の中央で、m）と、台地の下流端の崖の高さ（m）・始まる断面 */
export const CAP = 8, SCARP = { drop: 16, from: 108, rows: 4 };

/** 台地の面と平行に、硬い層が上を覆う地層。その下は軟らかい岩 */
export function capped(gsi = 50, hard = HARD, soft = SOFT) {
  return new Strata({
    rocks: { soft: softRock(soft, gsi), hard: hardRock(hard, gsi) },
    layers: [['soft', 1000 + TOP - CAP], ['hard', CAP + 8]], base: -1000, dip: [0, -SLOPE], dx: DX,
  });
}

/** 台地の下流端に、硬い層の下の軟らかい岩まで切る崖がある地面 */
export const scarp = (x, y) => surface(x, y) - Math.min(SCARP.drop, Math.max(0, y - SCARP.from) * (SCARP.drop / SCARP.rows));

export const ROCKS = {
  layers: { name: '硬い層をはさむ', note: `高さ${LAYER[0]}〜${LAYER[1]} mに硬い層`, strata: (gsi) => sandwich(0, gsi) },
  tilted: { name: '傾いた硬い層', note: `硬い層が下流へ1%上がる（上流へ沈む）。谷の中ほどで高さ${LAYER[0]}〜${LAYER[1]} m`, strata: (gsi) => sandwich(0.01, gsi) },
  caprock: { name: '硬い層が台地を覆う', note: `台地の上を厚さ${CAP} mの硬い層が覆い、下流端の高さ${SCARP.drop} mの崖で下の軟らかい岩が出ている`, strata: (gsi) => capped(gsi), surface: scarp },
  even: { name: '均質', note: '全体が軟らかい岩', strata: (gsi) => Strata.uniform(softRock(SOFT, gsi)) },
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
 * @param {keyof ROCKS} o.rock 地層の種類
 * @param {number} o.flow 水量（m³/秒）
 * @param {number} o.supply 送る砂利（m³/秒）。砂は同じ量、泥はその半分を送る
 * @param {number} [o.haste] 土砂の早回し
 * @param {number} [o.rockHaste] 岩だけにかける、さらなる早回し
 * @param {number} [o.flood] 洪水の割合（world.js）。1年のうち洪水が流れている割合。1 なら洪水が一年中続く（0.0.8 まで）
 * @param {object|null} [o.walls] 谷の壁の計算（walls.js）の設定。null なら壁は崩れない（0.0.2 と同じ）
 * @param {object|null} [o.falls] 滝と滝つぼの計算（falls.js）の設定。null なら水は宙に飛ばない（0.0.3 と同じ）
 * @param {object|null} [o.slopes] 斜面と雨の計算（slopes.js）の設定。null なら斜面は変わらない（0.0.6 と同じ）
 * @param {object|null} [o.pluck] 塊がはがれる計算（pluck.js）の設定。null なら塊ははがれない（0.0.7 と同じ）
 * @param {object|null} [o.boulders] 大岩の計算（boulders.js）の設定。null なら崩れた岩はすぐ砂利・砂・泥になる（0.0.7 と同じ）
 */
export function createValley({ rock = 'layers', flow = 40, supply = 0.05, haste = 20, rockHaste = 2000, flood = 1, toughness, walls = {}, falls = {}, slopes = {}, pluck = {}, boulders = {} } = {}) {
  const shape = ROCKS[rock].surface ?? surface;
  const bed = Float64Array.from({ length: NX * NY }, (_, i) => shape(i % NX, (i / NX) | 0));
  const wall = { type: 'wall' };
  const water = new Water({ nx: NX, ny: NY, dx: DX, bed, manning: 0.035, edges: { north: wall, west: wall, east: wall, south: { type: 'open' } } });
  const sediment = new Sediment(water, { grains: GRAINS, rock: bed, haste });
  // 割れ目の多さは、谷の壁と滝の裏の壁で同じにする
  const strata = ROCKS[rock].strata(walls?.gsi ?? 50);
  const bedrock = new Bedrock(sediment, { strata, haste: rockHaste, toughness, flood });
  const drops = falls ? new Falls(bedrock, falls) : null;
  const sides = walls ? new Walls(bedrock, walls) : null;
  const hills = slopes ? new Slopes(bedrock, slopes) : null;
  const peel = pluck ? new Plucking(bedrock, pluck) : null;
  const big = boulders ? new Boulders(bedrock, boulders) : null;
  const cells = [-1, 0, 1].map((k) => NX / 2 + k - 0.5 | 0);
  water.setSources(cells.map((x) => ({ x, y: 1, rate: flow / cells.length, radius: 0.5 })));
  const mix = [1, 1, 0.5];
  sediment.setFeed(cells.map((x) => ({ x, y: 1, rates: mix.map((m) => (m * supply) / cells.length) })));
  return { world: bedrock.world, water, sediment, bedrock, falls: drops, walls: sides, slopes: hills, pluck: peel, boulders: big, nx: NX, ny: NY, dx: DX };
}
