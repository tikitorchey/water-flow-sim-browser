// 斜面・岸・雨の計算を、理論解と比べる試験。テスト（Node）と実験室の両方から使う。
// 実際の谷や川との比較は時間がかかるので、tools/slope-reality.mjs に分けてある。

import { Reach, River, strickler } from './bank.js';
import { Debris, Hillside } from './landslide.js';
import { CRITICAL, QUARTZ } from './sediment.js';
import { Upland } from './upland.js';
import { GRAVITY as g, Water } from './water.js';

const WALL = { type: 'wall' };
const row = (n, f) => Array.from({ length: n }, (_, x) => f(x));
const sum = (a) => a.reduce((s, v) => s + v, 0);
const relative = (got, want) => sum(got.map((v, i) => Math.abs(v - want[i]))) / sum(want.map(Math.abs));

/** 高さ height、水平距離 run の一様な斜面（右へ下る）を、縦に切った2次元で作る */
export function plainSlope({ height, run, earth, cells = 24, ...rest }) {
  const dx = height / cells, foot = 2 * height, crest = 3 * height, nx = Math.round((crest + run + 3 * height) / dx);
  const ground = row(nx, (i) => foot + height * (1 - Math.min(1, Math.max(0, ((i + 0.5) * dx - crest) / (run || 1e-9)))));
  return new Hillside({ nx, ny: 1, dx, ground, rock: new Float64Array(nx), earth, ...rest });
}
/** いちばん小さい安全率 */
export function weakest(hill, rounds = 3) {
  let best = null;
  for (let k = 0; k < rounds; k++) best = hill.search(1500, 150);
  return best.factor;
}

/** 論文で安全率が公表されている一様な斜面。want は簡易 Bishop 法による値 */
export const PUBLISHED = [
  { source: 'arXiv:2412.01598 の例1', height: 5, run: 10, earth: { cohesion: 9.8, friction: 10, weight: 17.64 }, want: 1.343 },
  { source: 'arXiv:2412.01598 の例2', height: 8.5, run: 17, earth: { cohesion: 14.71, friction: 20, weight: 18.63 }, want: 1.736 },
];

/** 曲がりの半径 radius の一様な川で、横の砂利の動きが止まるときの水深の並び（m）。流量 flow になるように深さを決める */
function bendProfile({ ny, dx, slope, grain, radius, manning, flow, sideways = 1 / 1.5, repose = 0.7 }) {
  // 川底の横の傾き s は、内へ引かれる向き T と、重力で外へ落ちる分がつり合う値
  const tilt = (h) => {
    const T = ((2 / 0.41 ** 2) * (1 - (Math.sqrt(g) * manning) / h ** (1 / 6) / 0.41) * h) / radius, theta = (h * slope) / (QUARTZ * grain);
    let s = 0;
    for (let k = 0; k < 40; k++) {
      const up = (s * T) / Math.hypot(1, T), ease = (up + Math.sqrt(up * up + repose * repose - s * s)) / repose / Math.sqrt(1 + s * s);
      s = T * sideways * Math.sqrt(theta / (CRITICAL * ease));
    }
    return s;
  };
  const parts = 100, shape = (outer) => {
    const list = [outer];
    for (let y = 1, h = outer; y < ny; y++) { for (let k = 0; k < parts; k++) h = Math.max(0.05, h - (tilt(h) * dx) / parts); list.push(h); }
    return list;
  };
  const carried = (list) => sum(list.map((h) => (h ** (5 / 3) * Math.sqrt(slope) * dx) / manning));
  let a = 0.1, b = 5;
  for (let k = 0; k < 40; k++) { const m = (a + b) / 2; if (carried(shape(m)) > flow) b = m; else a = m; }
  return shape(a);
}

export const SLOPE_BENCHMARKS = {
  cliff: {
    name: '粘土の崖が立てる高さ', limit: 0.05, axis: '安全率', unit: '崖の高さ', wide: 'm',
    about: '摩擦のない粘土の垂直な崖。安全率は 3.83 × 粘着力 ÷（重さ × 高さ）になる（Taylor, 1937）。1を切る高さで崩れる。',
    run() {
      const earth = { cohesion: 30, friction: 0.01, weight: 18 }, x = [3, 4, 5, 6, 7, 8, 9, 10];
      const got = x.map((height) => weakest(plainSlope({ height, run: 0, earth, cells: 40 }), 8)), want = x.map((h) => (3.83 * earth.cohesion) / (earth.weight * h));
      return { error: relative(got, want), plot: { x, got, want, from: 2.5, to: 10.5 } };
    },
  },
  table: {
    name: '雨がつくる地下水の山', limit: 0.02, axis: '地下水面の高さ（m）',
    about: '両側を水路にはさまれた平らな土地に、弱い雨を降らせ続ける。地下水面は、真ん中が高い楕円の弧になるのが正解。',
    run() {
      const nx = 50, dx = 2, K = 2e-5, rain = 2e-7, last = (nx - 1) * dx;
      const hill = new Hillside({ nx, ny: 1, dx, ground: row(nx, () => 50), rock: row(nx, () => 0), earth: { cohesion: 1, friction: 30, weight: 18 }, conductivity: K, pores: 0.02, table: row(nx, () => 5) });
      hill.held = [[0, 5], [nx - 1, 8]];
      hill.seep(86400 * 300, rain);
      const got = [...hill.table], want = row(nx, (i) => Math.sqrt(25 + (39 * i * dx) / last + (rain / K) * i * dx * (last - i * dx)));
      return { error: relative(got, want), plot: { x: row(nx, (i) => (i + 0.5) * dx), got, want } };
    },
  },
  runout: {
    name: '崩れた土が流れ下る形', limit: 0.08, axis: '土の厚さ（m）',
    about: '27度の斜面で、厚さ5 mの土を一気に放す。4秒後の形を、摩擦のある粒の流れの理論解（Mangeney ら, 2000）と比べる。',
    run() {
      const nx = 200, dx = 1, slope = 0.5, friction = 0.4, start = 90, time = 4, deep = 5;
      const w = new Debris({ nx, ny: 1, dx, bed: row(nx, (i) => (nx - i) * dx * slope), friction, edges: { north: WALL, south: WALL } });
      w.fill((x) => (x < start ? deep : 0));
      w.runUntil(time);
      const k = 1 / (1 + slope ** 2), push = g * k * (slope - friction), c = k * Math.sqrt(g * deep);
      const from = 50, n = 110, got = row(n, (i) => w.h[w.at(from + i, 0)]);
      const want = row(n, (i) => {
        const x = (from + i + 0.5 - start) * dx - 0.5 * push * time * time;
        return x < -c * time ? deep : x > 2 * c * time ? 0 : (2 * c - x / time) ** 2 / (9 * g * k * k);
      });
      return { error: relative(got, want), plot: { x: row(n, (i) => (i + 0.5) * dx), got, want } };
    },
  },
  storm: {
    name: '夕立が斜面から流れ出る量', limit: 0.05, axis: '流れ出る水（mm/時）', unit: '時間', wide: '分',
    about: '長さ100 m、勾配5%の舗装された斜面に、毎時50 mmの雨を降らせる。流れ出る水が増えて雨の量に追いつくまでを、理論解と比べる。',
    run() {
      const nx = 50, dx = 2, slope = 0.05, manning = 0.03, rain = 50 / 3.6e6, length = nx * dx;
      const w = new Water({ nx, ny: 1, dx, bed: row(nx, (i) => (nx - i) * dx * slope), manning, viscosity: 0, edges: { north: WALL, south: WALL, west: WALL } });
      for (let i = 0; i < nx; i++) w.rain[w.at(i, 0)] = rain;
      const x = row(30, (k) => k + 1), a = Math.sqrt(slope) / manning, got = [];
      for (const minute of x) { w.runUntil(minute * 60); got.push((w.hu[w.at(nx - 1, 0)] / length) * 3.6e6); }
      const want = x.map((m) => Math.min(rain, (a * (rain * m * 60) ** (5 / 3)) / length) * 3.6e6);
      return { error: relative(got, want), plot: { x, got, want, from: 0, to: 31 } };
    },
  },
  bend: {
    name: '曲がった川の深い外側', limit: 0.05, axis: '水深（m）', unit: '外岸から', wide: 'm',
    about: '半径300 mで曲がり続ける砂利の川。底の流れが砂利を内側へ寄せ、重力が外側へ戻す。両者がつり合う断面と比べる。',
    run() {
      const nx = 3, ny = 20, dx = 2, slope = 0.005, grain = 0.03, radius = 300, manning = strickler(grain), deep = 1.1;
      const flow = (deep ** (5 / 3) * Math.sqrt(slope) * ny * dx) / manning;
      const w = new Reach({ nx, ny, dx, bed: Float64Array.from({ length: nx * ny }, (_, i) => (nx - (i % nx)) * dx * slope), manning, slope, flow });
      w.fill(() => deep, () => 2);
      const r = new River(w, { grain, haste: 50 });
      r.twist = () => { for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = w.at(x, y); r.swirl[i] = Math.hypot(w.hu[i], w.hv[i]) / radius; } };
      while (r.age < 86400 * 4) r.step();
      const got = row(ny, (y) => w.h[w.at(1, y)]), want = bendProfile({ ny, dx, slope, grain, radius, manning, flow });
      return { error: relative(got, want), plot: { x: row(ny, (y) => (y + 0.5) * dx), got, want } };
    },
  },
  hill: {
    name: '丸い尾根と、まっすぐな斜面', limit: 0.02, axis: '高さ（m）',
    about: '年0.15 mmで隆起する尾根。土がずり落ちる量と隆起がつり合うと、頂上は丸く、下へ行くほどまっすぐになる（Roering ら, 1999）。',
    run() {
      const nx = 41, dx = 2.5, creep = 0.004, steepest = 1.2, uplift = 1.5e-4, half = ((nx - 1) / 2) * dx;
      const u = new Upland({ nx, ny: 1, dx, height: row(nx, () => 0), K: 0, m: 0.5, creep, steepest, uplift, edges: { north: 'wall', south: 'wall' } });
      u.run(3e6, 2000);
      const slope = (x) => (x < 1e-9 ? 0 : ((creep * steepest ** 2) / (2 * uplift * x)) * (Math.sqrt(1 + ((2 * uplift * x) / (creep * steepest)) ** 2) - 1));
      const want = row(nx, (i) => { const from = Math.abs(i * dx - half), n = 400, d = (half - from) / n; let z = 0; for (let k = 0; k < n; k++) z += slope(from + (k + 0.5) * d) * d; return z; });
      const got = [...u.z];
      return { error: relative(got, want), plot: { x: row(nx, (i) => (i + 0.5) * dx), got, want } };
    },
  },
  river: {
    name: '山の川の縦断形', limit: 0.03, axis: '高さ（m）', unit: '河口から', wide: 'm',
    about: '隆起と、川が掘り下げる速さがつり合った川。上流ほど水が少ないので、上へ行くほど急になる曲線が正解。',
    run() {
      const nx = 80, dx = 50, K = 1e-5, m = 0.45, n = 1.05, uplift = 5e-4;
      const u = new Upland({ nx, ny: 1, dx, height: row(nx, (i) => i * 0.1), K, m, n, creep: 0, uplift, edges: { west: 'outlet', east: 'wall', north: 'wall', south: 'wall' } });
      u.run(3e6, 1000);
      const want = [0];
      for (let i = 1; i < nx; i++) want.push(want[i - 1] + (uplift / K / ((nx - i) * dx * dx) ** m) ** (1 / n) * dx);
      const got = [...u.z];
      return { error: relative(got, want), plot: { x: row(nx, (i) => (i + 0.5) * dx), got, want } };
    },
  },
};
