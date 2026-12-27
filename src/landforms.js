// できた地形を見分ける。図鑑のほか、お題や自動テストの判定にも使う想定で、描画には依存しない。

import { METERS_PER_CELL } from './terrain.js';

/** 図鑑の枠。unit は大きさの単位、soon は計算がまだ対応していない地形 */
export const LANDFORMS = {
  valley: {
    name: '谷', measure: '深さ', unit: 'm',
    text: '川が山を下へ削り、両側の斜面が崩れて広がった地形です。軟らかい岩では斜面がゆるくなり、広いV字の谷になります。',
  },
  gorge: {
    name: '峡谷', measure: '深さ', unit: 'm',
    text: '幅のわりに深い谷です。川が掘り下げる速さに、斜面が崩れて広がる速さが追いつかないとできます。硬い岩ほど壁が立ったまま残ります。',
  },
  cliff: {
    name: '崖', measure: '高さ', unit: 'm',
    text: '硬い地層が切り立って残った所です。下の軟らかい層が先に削られて支えを失うと、上の硬い層が崩れ、崖は形を保ったまま後ろへ下がります。',
  },
  fan: {
    name: '扇状地', measure: '広さ', unit: 'km²',
    text: '谷の出口で流れが弱まり、運んできた土砂を置いていった地形です。川筋が何度も向きを変えるので、扇のように広がります。',
  },
  lake: {
    name: '湖', measure: '広さ', unit: 'km²',
    text: 'くぼ地に水がたまった所です。あふれた水が出口を削り下げると、水位が下がって消えていきます。',
  },
  waterfall: { name: '瀑布', soon: true },
  bank: { name: '食岸', soon: true },
  pothole: { name: '甌穴', soon: true },
};

const AXES = [[1, 0, 1], [0, 1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2]];
const REACH = 16;

/** 川の1マスから両岸を見て、谷の深さと、半分の高さでの幅を測る（単位はマス） */
function crossSection(ground, n, x, y) {
  const bed = ground[y * n + x];
  let depth = 0, width = Infinity;
  for (const [dx, dy, len] of AXES) {
    const rim = [0, 0];
    for (let side = 0; side < 2; side++) {
      const s = side ? -1 : 1;
      for (let k = 1; k * len <= REACH; k++) {
        const px = x + dx * k * s, py = y + dy * k * s;
        if (px < 0 || py < 0 || px >= n || py >= n) break;
        rim[side] = Math.max(rim[side], ground[py * n + px] - bed);
      }
    }
    const d = Math.min(...rim);
    if (d <= depth) continue;
    depth = d;
    width = 0;
    for (const s of [1, -1]) {
      let k = 1;
      while (ground[(y + dy * k * s) * n + x + dx * k * s] - bed < d / 2) k++;
      width += k * len;
    }
  }
  return { depth, width };
}

/**
 * @returns {{id:string, x:number, y:number, size:number}[]} 条件を満たした地形。
 * x, y はマス座標、size は LANDFORMS の unit での大きさ
 */
export function detectLandforms(sim) {
  const { n, rock, loose, water, flow, initial } = sim, size = n * n;
  const ground = new Float32Array(size);
  for (let i = 0; i < size; i++) ground[i] = rock[i] + loose[i];
  const seen = {};
  const add = (id, x, y, value) => {
    const s = (seen[id] ||= { count: 0, best: -1, x: 0, y: 0 });
    s.count++;
    if (value > s.best) { s.best = value; s.x = x; s.y = y; }
  };
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x, cut = initial[i] - ground[i];
      if (cut < -1) add('fan', x, y, -cut);
      if (water[i] > 0.8) add('lake', x, y, water[i]);
      if (cut >= 4 && flow[i] > 0.02) {
        const { depth, width } = crossSection(ground, n, x, y);
        if (depth >= 5) add('valley', x, y, depth);
        if (depth >= 8 && width <= depth * 1.1) add('gorge', x, y, depth);
      }
      for (const j of [i + 1, i - 1, i + n, i - n]) {
        const face = ground[i] - ground[j];
        // もとから急だった所は数えず、新しく切り立った硬い岩だけを見る
        if (face < 4 || face - (initial[i] - initial[j]) < 2) continue;
        if (sim.terrain.erod[sim.layer(i, ground[i] - face / 2)] <= 0.12) { add('cliff', x, y, face); break; }
      }
    }
  }
  const need = { valley: 12, gorge: 6, cliff: 12, fan: 600, lake: 40 };
  const area = (s) => (s.count * METERS_PER_CELL ** 2) / 1e6;
  return Object.entries(seen).filter(([id, s]) => s.count >= need[id]).map(([id, s]) => {
    const flat = id === 'fan' || id === 'lake';
    return { id, x: s.x, y: s.y, size: flat ? +area(s).toFixed(2) : Math.round(s.best * METERS_PER_CELL) };
  });
}
