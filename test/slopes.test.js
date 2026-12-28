import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bedrock } from '../src/bedrock.js';
import { createValley } from '../src/linked-scenes.js';
import { Sediment } from '../src/sediment.js';
import { Slopes, weatheringOf } from '../src/slopes.js';
import { overhang, Strata } from '../src/strata.js';
import { Water } from '../src/water.js';

const YEAR = 3.156e7;
const GRAINS = [{ name: '砂利', size: 0.03 }, { name: '砂', size: 0.0005 }, { name: '泥', size: 0.00003 }];
const WALL = { type: 'wall' };

/** 小さな地形の上に、斜面と雨の計算だけを置く（水は流さない） */
function world({ nx = 12, ny = 12, dx = 4, height, strata, slopes = {}, water }) {
  const bed = Float64Array.from({ length: nx * ny }, (_, i) => height(i % nx, (i / nx) | 0));
  const w = new Water({ nx, ny, dx, bed, edges: { north: WALL, south: WALL, west: WALL, east: WALL } });
  if (water) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) w.h[w.at(x, y)] = water(x, y);
  const s = new Sediment(w, { grains: GRAINS, rock: bed });
  const B = new Bedrock(s, { strata });
  const S = new Slopes(B, slopes);
  return { w, s, B, S, nx, ny, dx };
}
const soft = { name: '軟らかい岩', tensile: 2e6, weathering: 5e-3 }, hard = { name: '硬い岩', tensile: 8e6, weathering: 2e-4 };
/** 粒ごとの、積もっている量の合計（m³） */
const bed = ({ s, w }) => s.grains.map((_, k) => { let a = 0; for (let i = 0; i < w.size; i++) a += s.top[k][i] + s.deep[k][i]; return a * w.dx ** 2; });
const rockVolume = ({ s, w, nx, ny }) => { let a = 0; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) a += s.rock[w.at(x, y)]; return a * w.dx ** 2; };

test('風化の速さ: 決めていない岩は、軟らかい岩と硬い岩の2点を両対数でつないだ線から決まる', () => {
  assert.ok(Math.abs(weatheringOf({ tensile: 2e6 }) / 5e-3 - 1) < 1e-9);
  assert.ok(Math.abs(weatheringOf({ tensile: 8e6 }) / 2e-4 - 1) < 1e-9);
  assert.equal(weatheringOf({ tensile: 2e6, weathering: 1e-3 }), 1e-3);
});

test('平らな岩は土になる。土が厚いほど遅くなり、厚さは厳密解どおり。岩と土の体積は保たれる', () => {
  const v = world({ height: () => 10, strata: Strata.uniform(soft) }), { s, w, S } = v;
  const before = rockVolume(v);
  S.run(100);
  const i = w.at(5, 5), H = w.z[i] - s.rock[i];
  const want = 0.5 * Math.log(1 + (5e-3 * 100) / (s.solid * 0.5));
  assert.ok(Math.abs(H / want - 1) < 1e-9, `土の厚さ ${H} m（厳密解 ${want} m）`);
  const lost = before - rockVolume(v), soil = bed(v).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(soil / lost - 1) < 1e-9, '岩が減った分だけ土（粒の体積）が増える');
  assert.ok(Math.abs(S.made.reduce((a, b) => a + b, 0) / lost - 1) < 1e-9);
  // 次の100年は、土が厚いぶん遅い
  const z0 = s.rock[i];
  S.run(100);
  assert.ok(z0 - s.rock[i] < 0.6 * (10 - z0), '土が育つと、岩が土になる速さは落ちる');
  // 土の粒は、岩の種類の regolith がなければ、いちばん粗い粒を除いて等分
  assert.ok(s.deep[0][i] + s.top[0][i] === 0 && Math.abs(s.deep[1][i] + s.top[1][i] - (s.deep[2][i] + s.top[2][i])) < 1e-12);
});

test('軟らかい岩の上に硬い岩が載った崖は、下だけがえぐれ、ひさしが持ちこたえられなくなって折れる。均質な崖はえぐれない', () => {
  const cliff = (x) => (x < 6 ? 30 : 10);
  // 下の 14 m は軟らかく、上の 6 m は硬い。速さは10倍にして、えぐれを早く育てる
  const caprock = new Strata({ rocks: { soft: { ...soft, weathering: 0.05 }, hard: { ...hard, weathering: 2e-3 } }, layers: [['soft', 24], ['hard', 100]], base: 0 });
  const v = world({ height: cliff, strata: caprock }), { s, w, S } = v;
  const i = w.at(5, 6), f = i * 4; // 東向きの面
  S.run(10);
  assert.ok(S.notch[f] > 0.4 && S.notch[f] < 0.5, `10年でえぐれ ${S.notch[f]} m（軟らかい岩と硬い岩の速さの差 × 10年 = 0.48 m）`);
  assert.ok(S.hollow[f] > 0);
  // ひさしの厚さは、面を6段に分けた上2段（20 m × 2/6）。折れる長さまで育てる
  const T = caprock.mass(caprock.rocks.hard).tension, Lc = overhang(T, (20 * 2) / 6, 26);
  const rockBefore = rockVolume(v);
  let years = 10;
  while (S.falls === 0 && years < 400) { S.run(1); years++; }
  assert.ok(S.falls > 0, 'ひさしが折れる');
  assert.ok(Math.abs(years - 10 * (Lc / 0.48)) < 0.2 * years, `折れたのは ${years} 年目（折れる長さ ${Lc.toFixed(2)} m から ${(10 * Lc / 0.48).toFixed(0)} 年ほど）`);
  assert.ok(rockVolume(v) < rockBefore, '崖の上のマスが下がる');
  // 体積: 岩の減り + まだ高さに表していないえぐれ = 生まれた粒
  const lost = (() => { let a = 0; for (let k = 0; k < s.rock.length; k++) a += (v.B.start[k] - s.rock[k]) * w.dx ** 2; return a; })();
  assert.ok(Math.abs((lost + S.owed()) / S.made.reduce((a, b) => a + b, 0) - 1) < 1e-9);

  const even = world({ height: cliff, strata: Strata.uniform(hard) });
  even.S.run(50);
  assert.equal(even.S.notch.reduce((a, b) => Math.max(a, b), 0), 0, '均質な崖は面ごと下がり、えぐれない');
  assert.ok(even.S.faced > 0);
});

test('土は低い方へずり落ちる。急な所ほど速く、土の体積は保たれる', () => {
  const v = world({ height: (x) => 20 - 0.5 * x * 4 * 0.5, strata: Strata.uniform({ ...soft, weathering: 0 }), slopes: { rain: 0 } }), { s, w, S, nx, ny } = v;
  // 斜面の上半分に土を1 m 置く
  for (let y = 0; y < ny; y++) for (let x = 0; x < 6; x++) { const i = w.at(x, y); s.deep[1][i] += s.solid; s.settle(i); }
  const total = bed(v).reduce((a, b) => a + b, 0);
  S.run(500);
  const after = bed(v).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(after / total - 1) < 1e-9, '土の体積は変わらない');
  const at = (x) => w.z[w.at(x, 6)] - s.rock[w.at(x, 6)];
  assert.ok(at(6) > 0.01, `土の端より下にも土が来る: ${at(6)} m`);
  assert.ok(at(0) < 1, '上の端の土は減る');
  assert.ok(Number.isFinite(at(nx - 1)));
});

test('雨水は集まって土を削り、川まで運ぶ。川に入った土は、早回しに見合う分だけ川底に積もる', () => {
  // 両側の斜面から、真ん中の水の流れる溝へ下る。斜面には土が2 m
  const height = (x) => 10 + Math.abs(x - 5.5) * 1.5;
  const v = world({ nx: 12, ny: 20, height, strata: Strata.uniform({ ...soft, weathering: 0 }), water: (x) => (x === 5 || x === 6 ? 1 : 0), slopes: { creep: 0 } });
  const { s, w, S, B } = v;
  for (let i = 0; i < w.size; i++) if (w.h[i] <= 0.02 && w.z[i] > 0) { s.deep[1][i] += 2 * s.solid; s.settle(i); }
  B.world.haste = 1; // 早回しなしなら、川に入った土はすべて川底に積もる
  const total = bed(v).reduce((a, b) => a + b, 0);
  S.run(50);
  assert.ok(S.washed > 0, `雨水が川へ運んだ土 ${S.washed} m³`);
  let channel = 0;
  for (let y = 0; y < 20; y++) for (const x of [5, 6]) { const i = w.at(x, y); for (let k = 0; k < 3; k++) channel += (s.top[k][i] + s.deep[k][i]) * w.dx ** 2; }
  assert.ok(Math.abs(channel / S.washed - 1) < 1e-9, '川のマスに着いた土 = 運ばれた土');
  assert.ok(Math.abs(bed(v).reduce((a, b) => a + b, 0) / total - 1) < 1e-9, '土の体積は保たれる');
  // 集水面積の大きい斜面の下ほど、多く削れる
  const lost = (x, y) => 2 - (w.z[w.at(x, y)] - s.rock[w.at(x, y)]);
  assert.ok(lost(4, 10) > lost(0, 10), `斜面の下 ${lost(4, 10)} m、上 ${lost(0, 10)} m`);
});

test('つないだ谷: 斜面と雨を入れても粒の総量は保たれ、谷の上の斜面に土ができ、壁の崩れの地下水面に雨が効く', () => {
  const v = createValley({ rock: 'layers', rockHaste: 3000 });
  while (v.world.time < 4 * YEAR) v.sediment.step();
  const S = v.slopes;
  assert.ok(S.time >= 3.75 * YEAR, `斜面の計算が動いた年数 ${S.time / YEAR}`);
  assert.ok(S.weathered > 0);
  for (const l of v.world.ledger()) {
    const into = l.fed + l.made + l.gained - l.worn;
    assert.ok(Math.abs((l.bed + l.water + l.out) / into - 1) < 1e-9);
  }
  assert.ok(v.world.recharge > 0);
  const { water: w, sediment: s } = v;
  const plateau = w.at(2, 60);
  assert.ok(w.z[plateau] - s.rock[plateau] > 0.005, '台地の上に土ができる');
  for (const list of [s.top, s.deep, s.load]) for (const a of list) assert.ok(a.every((x) => x >= -1e-12 && Number.isFinite(x)));
});
