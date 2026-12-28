import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECAY, plunge } from '../src/falls.js';
import { createValley } from '../src/linked-scenes.js';

const YEAR = 3.156e7;

/** 谷底（各断面でいちばん低い岩）の高さ */
function floor({ water: w, sediment: s, nx, ny }) {
  return Array.from({ length: ny }, (_, y) => { let a = Infinity; for (let x = 0; x < nx; x++) a = Math.min(a, s.rock[w.at(x, y)]); return a; });
}
/** いちばん大きな、隣の断面との谷底の落差と、その位置 */
function steepest(f, from = 10, to = f.length - 5) {
  let best = 0, at = from;
  for (let y = from; y < to; y++) if (f[y] - f[y + 1] > best) { best = f[y] - f[y + 1]; at = y; }
  return { best, at };
}

test('落ちる水: 落差の分だけ速くなり、水に突っ込むと厚さの約5倍の先から弱まる', () => {
  const a = plunge(2, 0.8, 5, 0);
  assert.ok(Math.abs(a.speed - Math.hypot(2.5, Math.sqrt(2 * 9.81 * 5))) < 1e-12);
  assert.equal(a.floor, a.speed, '下に水がなければ、そのままの速さで底に当たる');
  const shallow = plunge(2, 0.8, 5, 0.3), deep = plunge(2, 0.8, 5, 6);
  assert.equal(shallow.floor, shallow.speed, '浅い水では勢いを保つ');
  assert.ok(Math.abs(deep.floor / deep.speed - DECAY * Math.sqrt(deep.thick / deep.path)) < 1e-12);
  const deeper = plunge(2, 0.8, 5, 24);
  assert.ok(Math.abs(deeper.floor / deep.floor - 0.5) < 1e-9, '4倍深いと、底に届く速さは半分');
});

test('硬い層の下流端に、1マスで落ちる垂直な滝と滝つぼができる。滝がない計算では坂になる', () => {
  const run = (falls) => {
    const v = createValley({ rock: 'layers', rockHaste: 3000, falls });
    while (v.bedrock.time < 20 * YEAR) v.sediment.step();
    return v;
  };
  const v = run({}), f = floor(v), { best, at } = steepest(f);
  const old = floor(run(null)), before = steepest(old);
  assert.ok(best > 4, `1マスの落差 ${best} m`);
  assert.ok(best > 0.8 * (f[at - 1] - f[at + 2]), `落差がほぼ1マスに集まる: 1マス ${best} m、3マス ${f[at - 1] - f[at + 2]} m`);
  assert.ok(before.best < 0.7 * best, `滝がなければ、落差は数マスの坂に広がる: ${before.best} m`);
  assert.ok(v.falls.falls > 0, '滝の裏の壁が崩れる');
  // 粒の総量が保たれ、値が壊れない
  for (const l of v.walls.ledger()) {
    const into = l.fed + l.made + l.gained - l.worn;
    assert.ok(Math.abs((l.bed + l.water + l.out) / into - 1) < 1e-9);
  }
  for (const list of [v.sediment.top, v.sediment.deep, v.sediment.load]) for (const a of list) assert.ok(a.every((x) => x >= -1e-12 && Number.isFinite(x)));
});

test('滝つぼの深さには上限があり、砂利が少ないほど深い。削れた岩の体積は保たれる（壁・斜面・はがれ・大岩は変えない）', () => {
  const pool = (supply) => {
    const v = createValley({ rock: 'layers', supply, rockHaste: 3000, walls: null, slopes: null, pluck: null, boulders: null });
    while (v.bedrock.time < 20 * YEAR) v.sediment.step();
    const { water: w, sediment: s, bedrock: B, falls: F } = v;
    // 岩の体積: 減った分 = 岩の削れ + 滝つぼの底の削れ + 落ちた板 − まだ高さに表していない分
    let lost = 0;
    for (let i = 0; i < s.rock.length; i++) lost += (B.start[i] - s.rock[i]) * w.dx * w.dx;
    assert.ok(Math.abs((lost + F.owed()) / (B.removed + F.removed + F.fallen) - 1) < 1e-9);
    // いちばん流量の多い滝の、下の水面から滝つぼの岩の底までの深さ
    let best = -1, most = 0;
    for (let i = 0; i < s.rock.length; i++) { const q = Math.hypot(s.qx[i], s.qy[i]); if (F.drop[i] > 1 && q > most) { most = q; best = i; } }
    assert.ok(best >= 0, '滝がある');
    const j = F.by[best];
    return w.z[j] + w.h[j] - s.rock[j];
  };
  const few = pool(0.01), more = pool(0.05);
  assert.ok(few < 15 && more < 15, `底なしにならない: ${few} m、${more} m`);
  assert.ok(few > more, `砂利が少ないほど深い: ${few} m、${more} m`);
});

test('均質な岩のゆるい谷には、高い滝はできない', () => {
  const v = createValley({ rock: 'even', rockHaste: 3000 });
  while (v.bedrock.time < 20 * YEAR) v.sediment.step();
  assert.ok(steepest(floor(v)).best < 1.5);
});
