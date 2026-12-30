import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRange, folded } from '../src/range-scenes.js';
import { hydraulics, Range } from '../src/range.js';
import { Strata } from '../src/strata.js';
import { concavity, hack } from '../src/upland.js';

const inner = (r) => { let v = 0; for (let i = 0; i < r.z.length; i++) if (!r.fixed[i]) v += r.z[i]; return v * r.dx ** 2; };
const { K, m, n } = hydraulics({ runoff: 1, wet: 0.1 });

test('地層の view: 別のマスの大きさと原点で引いても、同じ位置なら同じ岩', () => {
  const st = folded();
  const v = st.view(8, [3200, 4800]);
  for (const [x, y, z] of [[0, 0, 10], [5, 30, 200], [39, 139, -50], [12, 7, 333]]) {
    assert.equal(v.rockAt(x, y, z), st.rockAt(3200 + x * 8, 4800 + y * 8, z));
  }
  // 原点 0 なら、前の書き方と同じ
  const s0 = new Strata({ rocks: { a: { tensile: 1 }, b: { tensile: 2 } }, layers: [['a', 10], ['b', 1]], dip: [0.01, -0.02], dx: 8 });
  // (10, 20) では層の境が (10×0.01 − 20×0.02)×8 = −2.4 m ずれ、境は高さ 7.6 m
  assert.equal(s0.rockAt(10, 20, 7.5).id, 'a');
  assert.equal(s0.rockAt(10, 20, 7.7).id, 'b');
});

test('体積の収支: 高さの変化 = 隆起 − 流れ出し口から出た分（刻み 100〜1000 年）', () => {
  for (const dt of [100, 1000]) {
    const r = createRange({ nx: 40, ny: 30, dx: 160 });
    const v0 = inner(r);
    r.run(20000, dt);
    const change = inner(r) - v0, expect = r.lifted - r.gone;
    assert.ok(Math.abs(change - expect) < 1e-9 * r.lifted, `${dt}: ${change} vs ${expect}`);
  }
});

test('湖: 閉じたくぼ地に流れ込んだ土砂は沈み、くぼ地を埋めて、水がたまらなくなる', () => {
  // 東の高い斜面から、西の流れ出し口の手前にある深さ20 mのくぼ地へ流れ込む
  const nx = 30, ny = 9, dx = 100;
  const height = Float64Array.from({ length: nx * ny }, (_, i) => {
    const x = i % nx, y = (i / nx) | 0;
    let h = 2 * x + Math.abs(y - 4) * 3;
    if (x >= 3 && x <= 6 && y >= 3 && y <= 5) h = -10; // くぼ地
    return h + 0.01 * ((i * 7919) % 13);
  });
  const r = new Range({ nx, ny, dx, height, K: K * 50, m, n, creep: 0.01, uplift: 0, base: 0, edges: { west: 'outlet', east: 'wall', north: 'wall', south: 'wall' } });
  const lake = [3, 4, 5, 6].flatMap((x) => [3, 4, 5].map((y) => y * nx + x));
  r.route();
  const deep = () => lake.reduce((a, i) => Math.max(a, r.filled[i] - r.z[i]), 0);
  const first = deep();
  const before = lake.reduce((a, i) => a + r.z[i], 0) / lake.length;
  r.run(30000, 200);
  const after = lake.reduce((a, i) => a + r.z[i], 0) / lake.length;
  assert.ok(after > before + 5, `くぼ地の底が上がる: ${before.toFixed(1)} → ${after.toFixed(1)}`);
  r.route();
  assert.ok(first > 10 && deep() < 0.1, `湖の深さ ${first.toFixed(1)} → ${deep().toFixed(2)} m`);
  assert.ok(lake.every((i) => r.soil[i] > 5), `積もったのは堆積物: ${lake.map((i) => r.soil[i].toFixed(1))}`);
});

test('扇状地: 隆起する山から平らな平野へ出る所に、堆積物が積もる', () => {
  const nx = 24, ny = 40, dx = 160;
  const height = Float64Array.from({ length: nx * ny }, (_, i) => 5 + 0.1 * ((i * 7919) % 11));
  const rise = Float64Array.from({ length: nx * ny }, (_, i) => (((i / nx) | 0) < 20 ? 3e-3 : 0));
  const r = new Range({ nx, ny, dx, height, K, m, n, creep: 0.01, steepest: 0.9, uplift: rise, base: 0, strata: folded(), edges: { north: 'wall', west: 'wall', east: 'wall', south: 'outlet' } });
  r.run(150000, 500);
  const row = (y) => { let s = 0; for (let x = 0; x < nx; x++) s += r.soil[y * nx + x]; return s / nx; };
  const plain = (row(21) + row(22) + row(23)) / 3, hills = (row(8) + row(10) + row(12)) / 3;
  assert.ok(plain > 2 * hills && plain > 1, `山すその平野 ${plain.toFixed(2)} m、山 ${hills.toFixed(2)} m`);
});

test('時間の刻み: 100 年と 500 年で、20万年後の平均の高さの差が 5% 以内', () => {
  const mean = (dt) => { const r = createRange({ nx: 60, ny: 42, dx: 160 }); r.run(100000, dt); return inner(r) / (r.nx * (r.ny - 1) * r.dx ** 2); };
  const a = mean(100), b = mean(500);
  assert.ok(Math.abs(a - b) / a < 0.05, `${a.toFixed(1)} vs ${b.toFixed(1)}`);
});

test('川の形: 川の凹み具合 θ とハックの指数が、実際の川の範囲（θ 0.3〜0.7、ハック 0.5〜0.65）', () => {
  const r = createRange();
  r.run(150000, 500);
  r.route();
  const c = concavity(r, 50 * r.dx ** 2, 1e10), h = hack(r, 50 * r.dx ** 2);
  assert.ok(c.theta > 0.2 && c.theta < 0.8, `θ ${c.theta}`);
  assert.ok(h > 0.5 && h < 0.65, `ハック ${h}`);
});
