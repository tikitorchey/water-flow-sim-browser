// 土砂の計算を、理論解や水槽実験と比べる試験。テスト（Node）と実験室の両方から使う。

import { bedload, CRITICAL, fallSpeed, grip, QUARTZ, Sediment, suspended } from './sediment.js';
import { GRAVITY as g, VISCOSITY, Water } from './water.js';

const WALL = { type: 'wall' };
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const relative = (got, want) => mean(got.map((v, i) => Math.abs(v - want[i]))) / mean(want.map(Math.abs));

/** 幅の狭い1列の水路 */
function flume({ nx, dx, bed, manning, west, east = { type: 'open' }, sediment }) {
  const w = new Water({ nx, ny: 1, dx, manning, bed: Float64Array.from({ length: nx }, (_, x) => bed(x)), edges: { north: WALL, south: WALL, west, east } });
  return { w, s: new Sediment(w, { rock: Float64Array.from({ length: nx }, (_, x) => bed(x)), ...sediment }) };
}
const row = (n, f) => Array.from({ length: n }, (_, x) => f(x));

/** 流量 q（m²/s）の水が、勾配 slope の一様な川で運ぶ土砂（m²/s） */
const capacity = (q, slope, manning, d) => {
  const stress = g * (q * manning / Math.sqrt(slope)) ** 0.6 * slope, reynolds = (Math.sqrt(QUARTZ * g * d) * d / VISCOSITY) ** 0.6;
  return bedload(stress, d, QUARTZ, CRITICAL, grip(slope, 0.6)) + q * suspended(stress, fallSpeed(d), reynolds);
};
/** それがちょうど supply になる勾配 */
function balanced(q, supply, manning, d) {
  let a = 1e-5, b = 0.5;
  for (let k = 0; k < 80; k++) { const m = Math.sqrt(a * b); if (capacity(q, m, manning, d) < supply) a = m; else b = m; }
  return a;
}

/** 誤差関数の補数（Numerical Recipes の近似、誤差 1e-7） */
function erfc(x) {
  const t = 1 / (1 + 0.5 * x);
  return t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
}

export const SEDIMENT_BENCHMARKS = {
  mud: {
    name: '泥が沈む距離', limit: 0.05, axis: '泥の濃さ（g/L）',
    about: '深くてゆっくりした水路に濁り水を流す。泥は沈む速さの分しか減らないので、濃さは下流へ指数関数で薄まるのが正解。',
    run({ size = 4.5e-5 } = {}) {
      const nx = 100, dx = 20, q = 0.6, depth = 3, fall = fallSpeed(size);
      const { w, s } = flume({ nx, dx, bed: () => 0, manning: 0.01, west: { type: 'fixed', flow: q }, east: { type: 'fixed', depth }, sediment: { grains: [{ size }] } });
      w.fill(() => depth, () => q / depth);
      s.setFeed([{ x: 0, y: 0, rates: [q * 1e-3 * dx] }]);
      while (w.time < 25000) s.step();
      const at = (x) => (s.load[0][w.at(x, 0)] / w.h[w.at(x, 0)]) * 2650;
      const got = row(nx, at), want = row(nx, (x) => at(0) * Math.exp((-fall * x * dx) / q));
      return { error: relative(got, want), plot: { x: row(nx, (x) => (x + 0.5) * dx), got, want } };
    },
  },
  slope: {
    name: '川が選ぶ勾配', limit: 0.05, axis: '川底の高さ（m）',
    about: '勾配1.2%で作った砂利の川に、一定の水と砂利を流し続ける。川は自分で掘り下げ、送られてくる砂利をちょうど運べる勾配に落ち着く。',
    run({ haste = 20, supply = 0.003, start = 0.012 } = {}) {
      const nx = 40, dx = 10, q = 3, manning = 0.04, size = 0.03;
      const { w, s } = flume({ nx, dx, bed: () => 0, manning, west: { type: 'fixed', flow: q }, sediment: { grains: [{ size }], haste } });
      s.cover((x) => (nx - 1 - x) * dx * start, [1]);
      const h = (q * manning / Math.sqrt(start)) ** 0.6;
      w.fill(() => h, () => q / h);
      s.setFeed([{ x: 0, y: 0, rates: [supply * dx] }]);
      while (s.age < 8e5) s.step();
      const got = row(nx, (x) => w.z[w.at(x, 0)]), want = balanced(q, supply, manning, size), end = nx - 6;
      const slope = (got[4] - got[end]) / ((end - 4) * dx);
      return { error: Math.abs(slope / want - 1), slope, want, plot: { x: row(nx, (x) => (x + 0.5) * dx), got, want: row(nx, (x) => got[end] + (end - x) * dx * want) } };
    },
  },
  overload: {
    name: '砂利を増やした川の埋まり方', limit: 0.1, axis: '埋まった厚さ（m）',
    about: '落ち着いた川に、運べる量の1.3倍の砂利を送り込む。上流から埋まり、その厚みが下流へ広がっていく。広がる速さを、熱が伝わるのと同じ形の理論解と比べる。',
    run({ haste = 20 } = {}) {
      const nx = 120, dx = 20, q = 3, supply = 0.003, manning = 0.04, size = 0.03, until = 3e5;
      const slope = balanced(q, supply, manning, size), base = (x) => (nx - 1 - x) * dx * slope;
      const { w, s } = flume({ nx, dx, bed: () => 0, manning, west: { type: 'fixed', flow: q }, sediment: { grains: [{ size }], haste } });
      s.cover((x) => 3 + base(x), [1]);
      const h = (q * manning / Math.sqrt(slope)) ** 0.6, more = 0.3 * supply;
      w.fill(() => h, () => q / h);
      s.setFeed([{ x: 0, y: 0, rates: [(supply + more) * dx] }]);
      for (let x = 0; x < nx; x++) s.load[0][w.at(x, 0)] = (supply / q) * h; // すでに落ち着いた川から始める
      while (s.age < until) s.step();
      // 勾配が変わると運べる量が変わる割合が、広がりやすさ（拡散係数）になる
      const raised = balanced(q, supply + more, manning, size);
      const K = more / (raised - slope) / s.solid, spread = 2 * Math.sqrt(K * until);
      const depth = (x) => { const e = (x * dx) / spread; return (raised - slope) * spread * (Math.exp(-e * e) / Math.sqrt(Math.PI) - e * erfc(e)); };
      const n = 80, got = row(n, (x) => w.z[w.at(x, 0)] - 3 - base(x)), want = row(n, depth);
      return { error: relative(got, want), plot: { x: row(n, (x) => (x + 0.5) * dx), got, want } };
    },
  },
  delta: {
    name: '湖へ伸びる三角州', limit: 0.05, axis: '高さ（m）',
    about: '砂利を運ぶ川が、深さ8 mの湖に注ぐ。先端の位置を、送った砂利の体積から求めた位置と比べる。急な前面は、粒が止まれる限界の勾配になる。',
    run({ haste = 20 } = {}) {
      const nx = 100, dx = 10, q = 3, supply = 0.003, manning = 0.04, size = 0.03, level = 8, until = 6e5, mouth = 20;
      const slope = balanced(q, supply, manning, size), h = (q * manning / Math.sqrt(slope)) ** 0.6;
      const bed = (x) => (x < mouth ? level - h + (mouth - x) * dx * slope : Math.max(0, level - h - (x - mouth + 1) * dx * 0.5));
      const { w, s } = flume({ nx, dx, bed, manning, west: { type: 'fixed', flow: q }, east: { type: 'fixed', depth: level }, sediment: { grains: [{ size }], haste } });
      w.fill((x, y, z) => Math.max(h, level - z), (x, y) => q / Math.max(h, level - bed(x)));
      s.setFeed([{ x: 0, y: 0, rates: [supply * dx] }]);
      while (s.age < until) s.step();
      const got = row(nx, (x) => w.z[w.at(x, 0)]), top = level - h;
      // 前面が半分の高さを横切る位置
      let f = mouth + 1;
      while (got[f + 1] > top / 2) f++;
      const front = f + (got[f] - top / 2) / (got[f] - got[f + 1]);
      // 体積の収支: 平衡勾配の上面と安息角の前面でできた三角州の体積 = 送った砂利の体積
      const volume = (supply * s.age) / s.solid / dx; // m²/m
      const shape = (e) => row(nx, (x) => Math.max(bed(x), x <= e ? top + (e - x) * dx * slope : top - (x - e) * dx * s.repose));
      let a = mouth, b = nx;
      for (let k = 0; k < 60; k++) { const m = (a + b) / 2; if (shape(m).reduce((t, z, x) => t + z - bed(x), 0) < volume) a = m; else b = m; }
      const want = shape(a), wanted = a + top / 2 / s.repose / dx;
      return { error: Math.abs((front - wanted) / (wanted - mouth)), advance: (front - mouth) * dx, wanted: (wanted - mouth) * dx,
        plot: { x: row(nx, (x) => (x + 0.5) * dx), bed: row(nx, bed), got, want } };
    },
  },
};

/**
 * 平らな地面の中央から水と砂を出し、縦横と斜めで山の広がりがどれだけ違うか（0 なら完全な円）
 */
export function moundRoundness({ nx = 41, until = 4e4 } = {}) {
  const dx = 16, c = (nx - 1) / 2, flat = new Float64Array(nx * nx);
  const w = new Water({ nx, ny: nx, dx, bed: flat, manning: 0.03 });
  const s = new Sediment(w, { rock: flat, grains: [{ size: 0.002 }], haste: 20 });
  w.setSources([{ x: c, y: c, rate: 200, radius: 2 }]);
  s.setFeed([{ x: c, y: c, rates: [2] }]);
  while (s.age < until) s.step();
  const reach = (ux, uy) => {
    const thick = (r) => {
      const x = c + r * ux, y = c + r * uy, a = Math.floor(x), b = Math.floor(y), p = x - a, q = y - b, t = (i, j) => s.sample(i, j).thickness;
      return (1 - q) * ((1 - p) * t(a, b) + p * t(a + 1, b)) + q * ((1 - p) * t(a, b + 1) + p * t(a + 1, b + 1));
    };
    let r = 0;
    while (thick(r) > 0.2 && r < c - 2) r += 0.02;
    return r;
  };
  const straight = reach(1, 0), diagonal = reach(Math.SQRT1_2, Math.SQRT1_2);
  return { straight, diagonal, difference: Math.abs(straight - diagonal) / straight };
}
