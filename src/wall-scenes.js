// 谷の壁の計算（walls.js）を、ひとつの崖で確かめるための地形。テストと実験室の両方で使う。

import { Bedrock } from './bedrock.js';
import { Sediment } from './sediment.js';
import { Strata } from './strata.js';
import { Walls } from './walls.js';
import { Water } from './water.js';

/**
 * 高さ height（m）の垂直な岩の崖と、その足元を流れない浅い水。崖の上は平ら
 * @param {object} o
 * @param {number} o.height 崖の高さ（m）
 * @param {number} [o.gsi] 岩の割れ目の少なさ
 * @param {number} [o.strength] 割れ目のない岩の引張強度（Pa）
 */
export function createCliff({ height, gsi = 5, strength = 2e6, nx = 36, ny = 24, dx = 2 }) {
  const edge = nx >> 1, bed = Float64Array.from({ length: nx * ny }, (_, i) => (i % nx < edge ? height : 0));
  const wall = { type: 'wall' };
  const water = new Water({ nx, ny, dx, bed, edges: { north: wall, south: wall, west: wall, east: wall } });
  water.fill((x) => (x >= edge + 2 ? 0.3 : 0));
  const sediment = new Sediment(water, { grains: [{ size: 0.03 }, { size: 0.0005 }, { size: 0.00003 }], rock: bed });
  sediment.fixOutlets();
  const bedrock = new Bedrock(sediment, { strata: Strata.from(strength, { gsi }), haste: 1 });
  const walls = new Walls(bedrock, { tries: 1500, refine: 60 });
  return { water, sediment, bedrock, walls, edge };
}
