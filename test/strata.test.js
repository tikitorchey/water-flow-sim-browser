import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capped, CAP, createValley, sandwich, SCARP, LAYER, PIVOT } from '../src/linked-scenes.js';
import { rockMass, Strata } from '../src/strata.js';

const YEAR = 3.156e7;

test('地層モデル: 層の並びと傾きから、その場所・高さの岩を引ける', () => {
  const st = new Strata({
    rocks: { a: { tensile: 1e6 }, b: { tensile: 5e6, gsi: 70 } },
    layers: [['a', 10], ['b', 5], ['a', 1]], base: 0, dip: [0, 0.1], dx: 2,
  });
  assert.equal(st.rockAt(0, 0, 9.9).tensile, 1e6);
  assert.equal(st.rockAt(0, 0, 12).tensile, 5e6);
  assert.equal(st.rockAt(0, 0, 15.1).tensile, 1e6, 'いちばん上の層は上へ続く');
  assert.equal(st.rockAt(0, 0, -50).tensile, 1e6, 'いちばん下の層は下へ続く');
  // 南へ5マス（10 m）進むと、層は 10 × 0.1 = 1 m 高くなる
  assert.equal(st.rockAt(0, 5, 10.5).tensile, 1e6);
  assert.equal(st.rockAt(0, 5, 11.5).tensile, 5e6);
  assert.deepEqual(st.column(0, 5).map(([r, lo, hi]) => [r.id, lo, hi]), [['a', -Infinity, 11], ['b', 11, 16], ['a', 16, Infinity]]);
  // 足りない性質は初期値で埋まり、岩の塊の強さは岩の種類ごとの値から求まる
  const b = st.rocks.b;
  assert.equal(b.mi, 10);
  assert.deepEqual(st.mass(b), rockMass({ tensile: 5e6, gsi: 70, mi: 10, weight: 26 }));
  assert.equal(st.mass(b), st.mass(b), '同じ岩の種類は1回だけ計算する');
});

test('地層モデル: 前からの「高さで強さを決める関数」を、同じ強さの岩の種類に直せる', () => {
  const st = Strata.from((x, y, z) => (z > 5 ? 8e6 : 2e6), { gsi: 25 });
  assert.equal(st.rockAt(3, 4, 6).tensile, 8e6);
  assert.equal(st.rockAt(3, 4, 6), st.rockAt(0, 0, 7), '同じ強さなら同じ岩の種類');
  assert.equal(st.rockAt(0, 0, 1).gsi, 25);
});

test('谷の地層: 傾けても、基準の断面では硬い層の高さが変わらない', () => {
  for (const dip of [-0.02, 0, 0.01]) {
    const st = sandwich(dip);
    assert.equal(st.rockAt(20, PIVOT, LAYER[0] + 0.01).tensile > 4e6, true);
    assert.equal(st.rockAt(20, PIVOT, LAYER[0] - 0.01).tensile > 4e6, false);
    assert.equal(st.rockAt(20, PIVOT, LAYER[1] - 0.01).tensile > 4e6, true);
  }
  // 台地を覆う硬い層は、台地の面と平行で、川筋の中央では厚さ CAP
  const st = capped(), top = (y) => 60 - y * 8 * 0.02;
  for (const y of [0, 50, 100]) {
    assert.equal(st.rockAt(20, y, top(y) - CAP + 0.01).tensile > 4e6, true);
    assert.equal(st.rockAt(20, y, top(y) - CAP - 0.01).tensile > 4e6, false);
  }
});

test('硬い層が台地を覆う谷: 崖の縁に、厚い硬い層を残した高い垂直な滝ができ、粒の総量が保たれる', () => {
  const v = createValley({ rock: 'caprock', rockHaste: 3000 });
  while (v.world.time < 8 * YEAR) v.sediment.step();
  const { water: w, sediment: s, world, nx, ny } = v;
  const floor = (y) => { let a = Infinity, at = 0; for (let x = 0; x < nx; x++) if (s.rock[w.at(x, y)] < a) { a = s.rock[w.at(x, y)]; at = x; } return [a, at]; };
  let best = 0, lip = 0;
  for (let y = 10; y < ny - 5; y++) { const d = floor(y)[0] - floor(y + 1)[0]; if (d > best) { best = d; lip = y; } }
  assert.ok(best > SCARP.drop, `1マスの落差 ${best} m`);
  assert.ok(Math.abs(lip - SCARP.from) <= 2, `滝の位置 ${lip}`);
  // 縁の柱に残る硬い層の厚さ
  const [z, x] = floor(lip);
  let cap = 0;
  for (let e = z - 0.05; e > z - 20; e -= 0.1) { if (world.strata.rockAt(x, lip, e).tensile > 4e6) cap += 0.1; else if (cap > 0) break; }
  assert.ok(cap > 0.75 * CAP, `縁の硬い層の厚さ ${cap} m`);
  for (const l of world.ledger()) {
    const into = l.fed + l.made + l.gained - l.worn;
    assert.ok(Math.abs(l.bed + l.water + l.out - into) < 1e-6 * Math.max(1, into), `収支 ${JSON.stringify(l)}`);
  }
});
