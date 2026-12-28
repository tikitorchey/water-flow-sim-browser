import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bedrock } from '../src/bedrock.js';
import { blockSize, Boulders, SIZES, sizeShares, SMALLEST } from '../src/boulders.js';
import { createValley } from '../src/linked-scenes.js';
import { erfc, frequency, Plucking, threshold } from '../src/pluck.js';
import { Sediment } from '../src/sediment.js';
import { Strata } from '../src/strata.js';
import { GRAVITY as g, Water } from '../src/water.js';

const YEAR = 3.156e7;
const GRAINS = [{ name: '砂利', size: 0.03 }, { name: '砂', size: 0.0005 }, { name: '泥', size: 0.00003 }];
const WALL = { type: 'wall' };
const hard = { name: '硬い岩', tensile: 8e6, joints: 1.5, beds: 0.6, friction: 35 };
const soft = { name: '軟らかい岩', tensile: 2e6, joints: 0.3, beds: 0.15, friction: 30 };

/** 小さな地形の上に、塊のはがれと大岩の計算を置く。水と流れは手で決める */
function world({ nx = 8, ny = 8, dx = 4, height, strata, pluck = true }) {
  const bed = Float64Array.from({ length: nx * ny }, (_, i) => height(i % nx, (i / nx) | 0));
  const w = new Water({ nx, ny, dx, bed, edges: { north: WALL, south: WALL, west: WALL, east: WALL } });
  const s = new Sediment(w, { grains: GRAINS, rock: bed });
  s.fixOutlets();
  const B = new Bedrock(s, { strata });
  const P = pluck ? new Plucking(B) : null;
  const O = new Boulders(B);
  return { w, s, B, P, O, nx, ny, dx };
}

/** 塊にかかる力のモーメントを、面ごとに細かく分けて足し合わせる（threshold の式を別の方法で確かめる） */
function brute({ length: L, height: H, exposed, top, down, friction, density, speed }) {
  const gw = 1000 * g, zp = Math.max(0, H - exposed), n = 4000;
  let torque = 0;
  for (let k = 0; k < n; k++) {
    const z = ((k + 0.5) / n) * H, dz = H / n, x = ((k + 0.5) / n) * L, dxx = L / n;
    const behind = top + gw * (H - z); // 後ろの割れ目
    torque += behind * dz * (z - zp);
    const pe = gw * Math.max(0, down - zp);
    if (z > zp) torque -= gw * Math.max(0, down - z) * dz * (z - zp); // むき出しの面
    else torque += (pe + gw * (zp - z)) * dz * (zp - z); // 支えとの間の割れ目
    const p0 = top + gw * H, p1 = pe + gw * zp, base = p0 + ((p1 - p0) * x) / L;
    torque += base * dxx * (L - x); // 底の押し上げ
    torque -= top * dxx * (L - x); // 上の水
  }
  torque -= (density * g * L * H * L) / 2;
  const force = 1000 * friction * speed * speed * L + 0.5 * 1000 * 0.1 * L * speed * speed;
  return torque + force * (H - zp);
}

test('塊の倒れの式: 面ごとに足し合わせたモーメントと、倒れ始める流速で 0 になる', () => {
  const cases = [
    { length: 1.5, height: 0.6, exposed: 5, top: 0, down: -3, friction: 0.015, density: 2650 },
    { length: 0.3, height: 0.15, exposed: 0.1, top: 4000, down: 0.5, friction: 0.01, density: 2650 },
    { length: 1, height: 1, exposed: 0.4, top: 0, down: 0.7, friction: 0.02, density: 2400 },
  ];
  for (const c of cases) {
    const { topple } = threshold({ ...c, grip: 0.7 });
    assert.ok(topple > 0 && topple < Infinity);
    const m = brute({ ...c, speed: Math.sqrt(topple) });
    assert.ok(Math.abs(m) < 1e-3 * c.density * g * c.length * c.height * c.length, `モーメントの残り ${m}`);
  }
});

test('塊のすべりの式: 下流側に支えがないときだけ。押し上げを引いた重さの摩擦と、押す力がつり合う流速', () => {
  const c = { length: 1.5, height: 0.6, exposed: 3, top: 0, down: -1, friction: 0.015, density: 2650, grip: 0.7 };
  const { slide } = threshold(c), gw = 1000 * g, W = c.density * g * c.length * c.height;
  const normal = W - (c.length * gw * c.height) / 2, push = (gw * c.height ** 2) / 2;
  const pull = 1000 * c.friction * c.length + 50 * c.length;
  assert.ok(Math.abs(slide - (c.grip * normal - push) / pull) < 1e-9);
  assert.equal(threshold({ ...c, exposed: 0.3 }).slide, Infinity, '下流側が支えられていればすべらない');
  assert.equal(threshold({ ...c, exposed: 0 }).topple, Infinity, 'むき出しの面がなければ倒れない');
  // 割れ目の細かい軟らかい岩の小さな塊ほど、弱い流れではがれる
  const small = threshold({ ...c, length: 0.3, height: 0.15 });
  assert.ok(Math.min(small.slide, small.topple) < 0.3 * Math.min(slide, threshold(c).topple));
});

test('はがれる頻度: 平均の流れで足りなければ乱れの揺らぎの確率で決まり、足りれば強い揺らぎごとにはがれる', () => {
  assert.ok(Math.abs(erfc(0) - 1) < 1e-7 && Math.abs(erfc(1) - 0.157299207) < 1e-7 && Math.abs(erfc(3) / 2.20904970e-5 - 1) < 1e-6);
  const f = (u) => frequency(u, 0.5, 0.01, 100);
  assert.ok(f(3) < f(5) && f(5) < f(8) && f(8) < f(10));
  assert.equal(f(11), 11 / (2.5 * 0.5));
  assert.equal(frequency(5, 0.5, 0.01, Infinity), 0);
});

test('大岩の大きさ: 割れ目の間隔でできる塊と同じ体積の球。段の間は対数で分ける', () => {
  assert.ok(Math.abs(blockSize(hard) - Math.cbrt((6 / Math.PI) * 1.5 * 1.5 * 0.6)) < 1e-12);
  assert.ok(blockSize(soft) > SMALLEST, '軟らかい岩の塊も、いちばん小さい大岩にはなる');
  assert.deepEqual(sizeShares(1), [0, 0, 1, 0, 0]);
  assert.deepEqual(sizeShares(9), [1, 0, 0, 0, 0]);
  const s = sizeShares(Math.SQRT2);
  assert.ok(Math.abs(s[1] - 0.5) < 1e-12 && Math.abs(s[2] - 0.5) < 1e-12);
});

test('平らな川底の塊ははがれない。段の縁の塊ははがれて、下のマスに大岩として積もり、積もった大岩が次の塊を支える', () => {
  // 西半分が高さ 12 m、東半分が 10 m の段。水は西から東へ、段を流れ落ちる
  const v = world({ height: (x) => (x < 4 ? 12 : 10), strata: Strata.uniform(soft) }), { w, s, P, O } = v;
  for (let y = 0; y < v.ny; y++) for (let x = 0; x < v.nx; x++) {
    const i = w.at(x, y);
    w.h[i] = 0.4; s.qx[i] = 2; // 単位幅あたり 2 m²/s
  }
  w.stableStep(); // 水のある範囲を決める
  const lip = w.at(3, 4), flat = w.at(1, 4), below = w.at(4, 4), z0 = s.rock[lip];
  P.act(1);
  assert.equal(s.rock[flat], 12, '平らな所ははがれない');
  assert.ok(P.taken[lip] > 0 && s.rock[lip] === z0, '段の縁ははがれる。上の層がマスの端から端まではがれるまでは、岩の高さは変えない');
  assert.ok(O.at(below).volume > 0, 'はがれた塊は下のマスに大岩として積もる');
  assert.ok(Math.abs(O.entered / P.removed - 1) < 1e-12, 'はがれた岩はすべて大岩になる');
  assert.ok(w.z[below] > 10, '大岩の分、下のマスの川底が高くなる');
  // 何回か続けると、縁の岩と下の大岩の高さがそろい、はがれが止まる
  for (let k = 0; k < 2000; k++) P.act(1);
  const rows = P.rows;
  for (let k = 0; k < 10; k++) P.act(1);
  assert.equal(P.rows, rows, '下に積もった大岩に支えられると、はがれは止まる');
  assert.ok(s.rock[w.at(2, 4)] < 12, '縁が下がると、その上流のマスに下流側のむき出しの面ができ、段は上流へ移る');
  assert.ok(Math.abs(O.entered / P.removed - 1) < 1e-12);
  let lost = 0;
  for (let y = 0; y < v.ny; y++) for (let x = 0; x < v.nx; x++) lost += (v.B.start[w.at(x, y)] - s.rock[w.at(x, y)]) * v.dx ** 2;
  assert.ok(Math.abs((lost + P.owed()) / P.removed - 1) < 1e-9, '岩の減り + まだ高さに表していない分 = はがれた岩');
});

test('大岩は、流れの引きずる力が十分なときだけ転がる。欠けた分も含めて、体積は保たれる', () => {
  const v = world({ height: () => 10, strata: Strata.uniform(hard), pluck: false }), { w, s, O, B } = v;
  const i = w.at(2, 4);
  O.add([[i, 1]], 1, 0.5, hard, 1);
  for (let y = 0; y < v.ny; y++) for (let x = 0; x < v.nx; x++) { const k = w.at(x, y); w.h[k] = 1; s.qx[k] = 1; }
  w.stableStep();
  // 1 m の大岩が動き出す引きずる力（摩擦速度²）は 0.03 × 1.65 × g × 1 ≈ 0.49 m²/s²
  s.pull.fill(0.3);
  O.act(10);
  assert.ok(Math.abs(O.at(i).volume - 0.5 * 16) < 1e-9, '弱い流れでは動かない');
  s.pull.fill(1.2);
  O.act(10);
  assert.ok(O.at(i).volume < 0.5 * 16 && O.at(w.at(3, 4)).volume > 0, '強い流れでは下流へ転がる');
  assert.ok(O.biggest === 1);
  // 跳ねる砂利にたたかれて欠け、1段小さくなる
  s.pull.fill(0);
  B.blow.fill(1e3);
  for (let k = 0; k < 20; k++) O.act(1e4);
  const per = O.stock(true);
  assert.ok(per[3] > 0 || per[4] > 0, '欠けた大岩は小さい段に移る');
  const stuff = (() => { let a = 0; for (const m of O.made) a += m; return a; })();
  assert.ok(Math.abs((O.stock() + O.exited + O.worn) / O.entered - 1) < 1e-9, '大岩の体積は、残り + 出た分 + 欠けた分');
  assert.ok(Math.abs(O.worn / stuff - 1) < 1e-9, '欠けた分は粒になる');
});

test('乾いた所の大岩は、岩の種類の速さで風化して小さくなる。硬い岩の大岩は何百年も残る', () => {
  const v = world({ height: () => 10, strata: Strata.uniform(hard), pluck: false }), { w, O } = v;
  const i = w.at(2, 2), j = w.at(5, 5);
  O.add([[i, 1]], 1, 1, { ...hard, weathering: 2e-4 }, 2);
  O.add([[j, 1]], 1, 1, { ...soft, weathering: 5e-3 }, 0.25);
  const span = 100 * YEAR / (O.world.haste * O.bedrock.sediment.haste);
  O.act(span);
  assert.ok(O.at(i).volume > 0.9 * 16, '硬い岩の 2 m の大岩は、100年たっても9割以上残る');
  assert.equal(O.at(j).volume, 0, '軟らかい岩の小さな大岩は、100年で砂利と土になる');
});

test('大岩とはがれを外すと、0.0.7 と同じ。入れると、収支は大岩を含めて保たれる', () => {
  const v = createValley({ rock: 'caprock', rockHaste: 3000, pluck: null, boulders: null });
  assert.equal(v.sediment.under, null);
  const u = createValley({ rock: 'caprock', rockHaste: 3000 });
  while (u.world.time < 6 * YEAR) u.sediment.step();
  const { pluck: P, boulders: O } = u;
  assert.ok(P.rows > 0, '崖の縁で塊がはがれる');
  assert.ok(Math.abs((O.stock() + O.exited + O.worn) / O.entered - 1) < 1e-9);
  for (const l of u.world.ledger()) {
    const left = l.bed + l.water + l.out, right = l.fed + l.made + l.gained - l.worn;
    assert.ok(Math.abs(left - right) <= 1e-6 * Math.max(1, right), `粒の収支 ${left} と ${right}`);
  }
});
