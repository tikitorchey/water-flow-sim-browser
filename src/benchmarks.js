// 水の計算を理論解と比べる試験。テスト（Node）と lab.html の両方から使う。
//
// どの試験も「初期の水」と「縁の条件」を渡すだけで、答えの形は Water には伝えない。

import { GRAVITY as g, VISCOSITY, Water } from './water.js';

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
/** 水深の誤差。ずれの合計 ÷ 理論の水深の合計 */
const relative = (got, want) => mean(got.map((v, i) => Math.abs(v - want[i]))) / mean(want.map(Math.abs));

/** 区間 [a, b] で単調な f が 0 になる所 */
function root(f, a, b) {
  const sign = Math.sign(f(a));
  for (let k = 0; k < 80; k++) { const m = (a + b) / 2; if (Math.sign(f(m)) === sign) a = m; else b = m; }
  return (a + b) / 2;
}

/** 幅の狭い1列の水路で計算し、水深の並びを返す */
function flume({ nx, dx, bed, edges, manning = 0, depth, until }) {
  const w = new Water({ nx, ny: 3, dx, manning, bed: Float64Array.from({ length: nx * 3 }, (_, i) => bed(i % nx)),
    edges: { north: { type: 'wall' }, south: { type: 'wall' }, ...edges } });
  w.fill((x, y, z) => depth(x, z));
  w.runUntil(until);
  return { w, h: Array.from({ length: nx }, (_, x) => w.sample(x, 1).depth) };
}

/** 縦軸を水面の高さにした、計算と理論の比較 */
const profile = (dx, bed, got, want) => ({
  x: got.map((_, i) => (i + 0.5) * dx), bed: got.map((_, i) => bed(i)),
  got: got.map((h, i) => h + bed(i)), want: want.map((h, i) => h + bed(i)),
});

function damBreak(nx, left, right) {
  const dx = 50 / nx, t = 3, flat = () => 0;
  const wall = { type: 'wall' };
  const { h } = flume({ nx, dx, bed: flat, edges: { west: wall, east: wall }, depth: (x) => (x < nx / 2 ? left : right), until: t });
  const c = Math.sqrt(g * left);
  let middle = 0, um = 0, shock = 0;
  if (right > 0) {
    // Stoker: 引き波と段波の間の水深を、両側の条件が合うように求める
    const push = (m) => (m - right) * Math.sqrt((g * (m + right)) / (2 * m * right));
    middle = root((m) => push(m) - 2 * (c - Math.sqrt(g * m)), right, left);
    um = push(middle);
    shock = (middle * um) / (middle - right);
  }
  const want = h.map((_, i) => {
    const s = ((i + 0.5) * dx - 25) / t;
    if (s <= -c) return left;
    const fan = (2 * c - s) ** 2 / (9 * g);
    if (right === 0) return s < 2 * c ? fan : 0;
    return s < um - Math.sqrt(g * middle) ? fan : s < shock ? middle : right;
  });
  return { error: relative(h, want), plot: profile(dx, flat, h, want) };
}

/** 水深 h(x) を先に決め、それが答えになる川底を逆算する（MacDonald の方法） */
function designed(nx, length, q, manning, depth, slopeOf, edges, start) {
  const dx = length / nx, fine = 200, bedAt = [0];
  const fall = (x) => { const h = depth(x); return (1 - (q * q) / (g * h ** 3)) * slopeOf(x) + (manning * q) ** 2 / h ** (10 / 3); };
  // マスの中央から中央まで積分する
  for (let i = 1; i < nx; i++) {
    let sum = 0;
    for (let k = 0; k < fine; k++) sum += fall((i - 0.5 + (k + 0.5) / fine) * dx);
    bedAt.push(bedAt[i - 1] - (sum * dx) / fine);
  }
  const base = -bedAt[nx - 1], bed = (i) => bedAt[i] + base;
  const { h } = flume({ nx, dx, bed, edges, manning, depth: start, until: 1500 });
  const want = h.map((_, i) => depth((i + 0.5) * dx));
  return { error: relative(h, want), plot: profile(dx, bed, h, want) };
}

export const BENCHMARKS = {
  lake: {
    name: '静かな湖', limit: 1e-9, unit: 'm/s',
    about: '底に島がある湖を、何もせずに置いておく。水面が平らなら、水は動かないのが正解。',
    run() {
      const nx = 100, dx = 0.25, bed = (i) => Math.max(0, 0.9 - 0.05 * ((i + 0.5) * dx - 12) ** 2), wall = { type: 'wall' };
      const { w, h } = flume({ nx, dx, bed, edges: { west: wall, east: wall }, depth: (x, z) => 0.5 - z, until: 60 });
      const want = h.map((_, i) => Math.max(0, 0.5 - bed(i)));
      let error = 0;
      for (let x = 0; x < nx; x++) error = Math.max(error, w.sample(x, 1).speed);
      return { error, plot: profile(dx, bed, h, want) };
    },
  },
  dryDam: {
    name: 'ダムの決壊（下流は乾いた地面）', limit: 0.05,
    about: '水深2 mのダムの壁が一瞬で消える。3秒後の水面を Ritter の理論解と比べる。',
    run: (nx = 200) => damBreak(nx, 2, 0),
  },
  wetDam: {
    name: 'ダムの決壊（下流に水がある）', limit: 0.05,
    about: '下流に0.4 mの水があると、切り立った段波が走る。Stoker の理論解と比べる。',
    run: (nx = 200) => damBreak(nx, 2, 0.4),
  },
  rapids: {
    name: '緩やかな流れから急流へ', limit: 0.05,
    about: '途中で急になる川。流れが波より遅い状態から速い状態へ切り替わる。摩擦を含む理論解と比べる。',
    run(nx = 100) {
      const q = 2, critical = Math.cbrt((q * q) / g);
      const t = (x) => Math.tanh((x - 50) / 15);
      return designed(nx, 100, q, 0.033, (x) => critical * (1 - 0.3 * t(x)), (x) => (-0.3 * critical * (1 - t(x) ** 2)) / 15,
        { west: { type: 'fixed', flow: q }, east: { type: 'open' } }, () => 0.3);
    },
  },
  jump: {
    name: '跳ね水', limit: 0.05,
    about: '川底の盛り上がりを越えた急流が、下流の深い水にぶつかって跳ね上がる。水面が不連続になる位置まで理論解と比べる。',
    run(nx = 100) {
      const q = 0.18, down = 0.33, dx = 25 / nx;
      const bed = (i) => { const x = (i + 0.5) * dx; return x > 8 && x < 12 ? 0.2 - 0.05 * (x - 10) ** 2 : 0; };
      const { h } = flume({ nx, dx, bed, edges: { west: { type: 'fixed', flow: q }, east: { type: 'fixed', depth: down } }, depth: (x, z) => down - z, until: 400 });
      const critical = Math.cbrt((q * q) / g), energy = (d) => d + (q * q) / (2 * g * d * d);
      const crest = 0.2 + energy(critical);
      const upstream = (z) => root((d) => energy(d) + z - crest, critical, 2);
      const fast = (z) => root((d) => energy(d) + z - crest, 0.01, critical);
      const slow = (z) => root((d) => energy(d) + z - energy(down), critical, 2);
      const force = (d) => (q * q) / d + 0.5 * g * d * d;
      const z = (x) => (x > 8 && x < 12 ? 0.2 - 0.05 * (x - 10) ** 2 : 0);
      // 跳ね水は、前後で運動量がつり合う所に立つ
      const at = root((x) => force(fast(z(x))) - force(slow(z(x))), 10.6, 12);
      const want = h.map((_, i) => { const x = (i + 0.5) * dx; return x < 10 ? upstream(z(x)) : x < at ? fast(z(x)) : slow(z(x)); });
      return { error: relative(h, want), plot: profile(dx, bed, h, want) };
    },
  },
  film: {
    name: '坂を流れる薄い水膜', limit: 0.02, axis: '厚さ（mm）',
    about: '勾配10%の坂を、厚さ1 mmに満たない水が流れる。乱れが起きず、水の粘り気だけで速さが決まるので、Nusselt の厳密解と比べられる。',
    run(nx = 100) {
      const dx = 0.05, q = 5e-5, slope = 0.1, depth = Math.cbrt((3 * VISCOSITY * q) / (g * slope)), bed = (i) => (nx - 1 - i) * dx * slope;
      const { h } = flume({ nx, dx, bed, edges: { west: { type: 'fixed', flow: q, depth }, east: { type: 'open' } }, depth: () => depth / 2, until: 200 });
      const want = h.map(() => depth), mm = (v) => v.map((d) => d * 1000);
      return { error: relative(h, want), plot: profile(dx, () => 0, mm(h), mm(want)) };
    },
  },
  bowl: {
    name: 'お椀の中で揺れる水', limit: 0.05,
    about: '丸いお椀の中で水が膨らんだり縮んだりする。岸が動き続ける2次元の試験で、Thacker の理論解と比べる。3往復後の水深。',
    run(nx = 100) {
      const size = 4, dx = size / nx, a = 1, r0 = 0.8, h0 = 0.1, A = (a * a - r0 * r0) / (a * a + r0 * r0);
      const omega = Math.sqrt(8 * g * h0) / a, until = (3 * 2 * Math.PI) / omega;
      const r2 = (x, y) => ((x + 0.5) * dx - size / 2) ** 2 + ((y + 0.5) * dx - size / 2) ** 2;
      const bedAt = (x, y) => -h0 * (1 - r2(x, y) / (a * a));
      const depth = (x, y, t) => {
        const k = 1 - A * Math.cos(omega * t);
        return Math.max(0, h0 * (Math.sqrt(1 - A * A) / k - 1 - (r2(x, y) / (a * a)) * ((1 - A * A) / (k * k) - 1)) - bedAt(x, y));
      };
      const w = new Water({ nx, ny: nx, dx, manning: 0, bed: Float64Array.from({ length: nx * nx }, (_, i) => bedAt(i % nx, (i / nx) | 0)) });
      w.fill((x, y) => depth(x, y, 0));
      w.runUntil(until);
      const got = [], want = [];
      for (let y = 0; y < nx; y++) for (let x = 0; x < nx; x++) { got.push(w.sample(x, y).depth); want.push(depth(x, y, until)); }
      const row = (nx / 2) * nx, bed = (i) => bedAt(i, nx / 2);
      return { error: relative(got, want), plot: profile(dx, bed, got.slice(row, row + nx), want.slice(row, row + nx)) };
    },
  },
};

/** 一様な斜面を流れる川の流速。@returns {{got:number, want:number, froude:number}} want はマニング則の値（m/s） */
export function slopeFlow(slope, flow, { dx = 16, manning = 0.035, nx = 40 } = {}) {
  const bed = (i) => (nx - i) * dx * slope;
  const normal = (flow * manning / Math.sqrt(slope)) ** 0.6;
  const { w } = flume({ nx, dx, bed, manning, edges: { west: { type: 'fixed', flow, depth: normal }, east: { type: 'open' } }, depth: () => normal * 0.5, until: 4000 });
  const { speed, froude } = w.sample(nx / 2, 1);
  return { got: speed, want: flow / normal, froude };
}

/** 円柱形の水を崩し、縦横と斜めで広がり方がどれだけ違うか（0 なら完全な円） */
export function roundness(nx = 121) {
  const w = new Water({ nx, ny: nx, dx: 1, bed: new Float64Array(nx * nx), manning: 0.03 }), c = (nx - 1) / 2;
  w.fill((x, y) => (Math.hypot(x - c, y - c) < nx / 6 ? 2 : 0));
  w.runUntil(5);
  const reach = (dx, dy) => {
    const depth = (r) => { // 斜めの向きは、周りの4マスから補間する
      const x = c + r * dx, y = c + r * dy, a = Math.floor(x), b = Math.floor(y), s = x - a, t = y - b;
      return (1 - t) * ((1 - s) * w.sample(a, b).depth + s * w.sample(a + 1, b).depth) + t * ((1 - s) * w.sample(a, b + 1).depth + s * w.sample(a + 1, b + 1).depth);
    };
    let r = 0;
    while (depth(r) > 0.05) r += 0.05;
    return r;
  };
  const straight = reach(1, 0), diagonal = reach(Math.SQRT1_2, Math.SQRT1_2);
  return { straight, diagonal, difference: Math.abs(straight - diagonal) / straight };
}
