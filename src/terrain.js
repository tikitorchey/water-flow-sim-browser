// 初期地形と地層。高さと水平距離の単位はどちらも「マス」（1マス = METERS_PER_CELL m）。

export const GRID = 256;
export const METERS_PER_CELL = 16;
/** ジオラマの底面の高さ */
export const BASE_Z = -10;

/** 地層表: 層序座標 zs = TABLE_MIN + i * TABLE_STEP */
export const TABLE_MIN = -40;
export const TABLE_STEP = 0.25;
export const TABLE_SIZE = 512;

/**
 * 岩の種類。
 * erod: 削れやすさ（1 = もっとも軟らかい）
 * tan: 崩れずに立っていられる勾配（1マスあたりの落差）
 */
export const ROCKS = {
  mud: { name: '泥岩', erod: 1.0, tan: 0.75, color: [0.50, 0.44, 0.41] },
  sand: { name: '砂岩', erod: 0.4, tan: 1.5, color: [0.80, 0.62, 0.40] },
  tuff: { name: '凝灰岩', erod: 0.65, tan: 1.05, color: [0.87, 0.80, 0.66] },
  weld: { name: '溶結凝灰岩', erod: 0.07, tan: 6.5, color: [0.61, 0.33, 0.26] },
  granite: { name: '花崗岩', erod: 0.12, tan: 3.2, color: [0.70, 0.67, 0.66] },
};

/** layers: 下から順に [岩, 厚さ] を繰り返す */
export const PRESETS = {
  alternating: {
    name: '互層の山',
    note: '硬い層と軟らかい層が交互。谷が階段状の崖になる',
    seed: 11, shape: 'mountain', height: 50, dip: [0.03, -0.02], warp: 2.2,
    layers: [['mud', 7], ['weld', 4.5], ['tuff', 6], ['sand', 4], ['mud', 5], ['weld', 5.5]],
  },
  plateau: {
    name: '台地',
    note: '硬い層が台地の上を覆う。深い峡谷ができる',
    seed: 23, shape: 'plateau', height: 40, dip: [0.012, 0.008], warp: 1.0,
    layers: [['sand', 6], ['mud', 9], ['weld', 5], ['tuff', 10], ['sand', 4], ['mud', 7], ['weld', 5]],
  },
  soft: {
    name: 'やわらかい山',
    note: '泥岩と凝灰岩が中心。谷が広がり、麓に扇状地が育つ',
    seed: 37, shape: 'mountain', height: 46, dip: [-0.05, 0.03], warp: 3.5,
    layers: [['mud', 9], ['tuff', 6], ['mud', 5], ['sand', 3]],
  },
};

function hash(x, y, seed) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x, y, seed, octaves) {
  let sum = 0, amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x, y, seed + o * 101);
    total += amp;
    // 格子の向きが見えないよう、オクターブごとに回転させる
    [x, y] = [1.6 * x - 1.2 * y + 17.3, 1.2 * x + 1.6 * y - 9.1];
    amp *= 0.5;
  }
  return sum / total;
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** @returns {{n:number, rock:Float64Array, offset:Float32Array, vary:Float32Array, erod:Float32Array, tan:Float32Array, rockIds:string[]}} */
export function createTerrain(presetId, n = GRID) {
  const p = PRESETS[presetId];
  const rock = new Float64Array(n * n);
  const offset = new Float32Array(n * n);
  const vary = new Float32Array(n * n);
  const k = 256 / n; // 小さな格子でも同じ形を粗く表す
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const px = x * k, py = y * k;
      const wx = 26 * (fbm(px / 60, py / 60, p.seed + 7, 3) - 0.5);
      const wy = 26 * (fbm(px / 60, py / 60, p.seed + 8, 3) - 0.5);
      const dx = (px + wx - 128) / 128, dy = (py + wy - 118) / 128;
      const r = Math.hypot(dx, dy * 1.08);
      const rough = fbm(px / 42, py / 42, p.seed, 5);
      const ridge = 1 - Math.abs(2 * fbm((px + wx) / 58, (py + wy) / 58, p.seed + 3, 4) - 1);
      const plain = 4 + 3.5 * (1 - Math.min(1, r)) + 1.6 * rough;
      let h;
      if (p.shape === 'plateau') {
        const edge = r + 0.35 * (rough - 0.5);
        h = p.height * (0.72 * smooth(0.84, 0.55, edge) + 0.28 * smooth(0.6, 0.1, edge)) + 4 * (rough - 0.5) * smooth(0.9, 0.6, r);
      } else {
        const m = Math.max(0, 1 - r / 0.92);
        h = p.height * Math.pow(m, 1.25) * (0.62 + 0.62 * ridge) + 9 * (rough - 0.5) * smooth(0, 0.35, m);
      }
      const i = y * n + x;
      rock[i] = (plain + Math.max(0, h)) / k;
      offset[i] = p.dip[0] * (px - 128) + p.dip[1] * (py - 128) + p.warp * 2 * (fbm(px / 90, py / 90, p.seed + 20, 2) - 0.5);
      // 割れ目や風化のむら。川筋が曲がり、崖の縁が入り組むもとになる
      vary[i] = Math.pow(3.2, 2 * (0.65 * fbm(px / 11, py / 11, p.seed + 40, 2) + 0.35 * hash(x, y, p.seed + 41) - 0.5) * 1.5);
    }
  }
  const erod = new Float32Array(TABLE_SIZE), tan = new Float32Array(TABLE_SIZE), rockIds = [];
  const cycle = p.layers.reduce((s, l) => s + l[1], 0);
  for (let i = 0; i < TABLE_SIZE; i++) {
    let z = (((TABLE_MIN + i * TABLE_STEP) % cycle) + cycle) % cycle, id = p.layers[0][0];
    for (const [rockId, thick] of p.layers) {
      id = rockId;
      if (z < thick) break;
      z -= thick;
    }
    rockIds.push(id);
    erod[i] = ROCKS[id].erod;
    tan[i] = ROCKS[id].tan;
  }
  return { n, rock, offset, vary, erod, tan, rockIds };
}

/** ゆるい斜面に、林のまとまりを作りながら木を並べる。[x, y, 大きさ, 色のむら] の並び */
export function plantTrees(terrain, seed = 5) {
  const { n, rock } = terrain, trees = [];
  for (let y = 3; y < n - 3; y++) {
    for (let x = 3; x < n - 3; x++) {
      const i = y * n + x;
      const slope = Math.hypot(rock[i + 1] - rock[i - 1], rock[i + n] - rock[i - n]) / 2;
      const grove = smooth(0.5, 0.68, fbm(x / 17, y / 17, seed, 3));
      const chance = 0.32 * grove * smooth(0.85, 0.4, slope) * smooth(44, 26, rock[i]) + 0.004;
      if (slope > 0.9 || hash(x, y, seed + 1) > chance) continue;
      trees.push(x + 0.8 * (hash(x, y, seed + 2) - 0.5), y + 0.8 * (hash(x, y, seed + 3) - 0.5),
        1.3 + 1.3 * hash(x, y, seed + 4), hash(x, y, seed + 5));
    }
  }
  return new Float32Array(trees);
}
