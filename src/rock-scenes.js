// 岩の実験室の水路。Scheingross, Lamb & Fuller (2019) の水槽実験と同じ傾き・粒・岩の強さを標準にしている。

import { Rock } from './rock.js';
import { Water } from './water.js';

export const SLOPES = { steep: ['急（19.5%）', 0.195], middle: ['中（6%）', 0.06], gentle: ['緩い（1%）', 0.01] };
/** 実験で岩の代わりに使われた発泡材の引張強度（Pa） */
export const SOFT = 0.32e6;
const HARD = 2 * SOFT;
/** 水平な地層。25 cm ごとに、厚さ10 cm の硬い層がはさまる */
const layered = (x, y, z) => (((z % 0.25) + 0.25) % 0.25 < 0.1 ? HARD : SOFT);
export const ROCKS = { even: ['均質', () => SOFT], layers: ['硬い層と交互', layered] };

/**
 * @param {object} o
 * @param {number} o.slope 傾き
 * @param {number} o.gravel 幅1 m あたりに送る砂利（kg/秒）
 * @param {number} [o.flow] 幅1 m あたりの水（m²/秒）
 * @param {number} [o.length] @param {number} [o.width] 水路の長さと幅（m）
 */
export function createChannel({ slope, gravel, strength = () => SOFT, flow = 0.095, length = 6, width = 0.6, dx = 0.05, haste = 300, bundle = 0.5, seed = 1 }) {
  const nx = Math.round(length / dx), ny = Math.max(1, Math.round(width / dx)), manning = 0.019;
  const depth = ((manning * flow) / Math.sqrt(slope)) ** 0.6; // この傾きでつり合う水深
  const wall = { type: 'wall' };
  const water = new Water({
    nx, ny, dx, manning,
    bed: Float64Array.from({ length: nx * ny }, (_, i) => -slope * (i % nx) * dx),
    edges: { west: { type: 'fixed', depth, flow }, east: { type: 'open' }, north: wall, south: wall },
  });
  water.fill(() => depth, () => flow / depth);
  const rock = new Rock(water, { size: 0.024, strength, haste, bundle, seed });
  rock.setFeed([{ x: 1, y: (ny - 1) / 2, rate: (gravel * ny * dx) / rock.density, spread: ny }]);
  return { water, rock, slope };
}

/** 横の位置 y の断面で、limit（m）より大きい段差を上流から順に数える。{brink, pool} はマスの番号、drop は落差（m） */
export function findDrops({ water: w, rock: r }, y, limit = 0.05) {
  const cut = (x) => r.start[w.at(x, y)] - r.rock[w.at(x, y)], turns = [];
  let low = 0, high = 0, dir = 0;
  for (let x = 1; x < w.nx; x++) {
    if (cut(x) > cut(high)) high = x;
    if (cut(x) < cut(low)) low = x;
    if (dir <= 0 && cut(x) - cut(low) > limit) { turns.push(low); dir = 1; high = x; }
    else if (dir >= 0 && cut(high) - cut(x) > limit) { if (dir === 1) turns.push(high); dir = -1; low = x; }
  }
  if (dir === 1) turns.push(high);
  const drops = [];
  for (let k = 0; k + 1 < turns.length; k += 2) {
    drops.push({ brink: turns[k], pool: turns[k + 1], drop: r.rock[w.at(turns[k], y)] - r.rock[w.at(turns[k + 1], y)] });
  }
  return drops;
}
