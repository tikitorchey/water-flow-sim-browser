import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createValley, LAYER } from '../src/linked-scenes.js';
import { createCliff } from '../src/wall-scenes.js';
import { overhang, rockMass } from '../src/walls.js';

const YEAR = 3.156e7;
const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length;

/** 各断面の、岩が1 m以上削れた幅（m）と、いちばん深く削れた深さ（m） */
function shape({ water: w, sediment: s, bedrock: r, nx, ny, dx }, from = 5, to = ny - 5) {
  const widths = [], depths = [];
  for (let y = from; y < to; y++) {
    let n = 0, deep = 0;
    for (let x = 0; x < nx; x++) { const i = w.at(x, y), cut = r.start[i] - s.rock[i]; if (cut > 1) n++; deep = Math.max(deep, cut); }
    widths.push(n * dx); depths.push(deep);
  }
  return { widths, depths };
}

test('岩の塊の強さは、割れ目が多いほど弱い', () => {
  const a = rockMass({ tensile: 2e6, gsi: 75 }), b = rockMass({ tensile: 2e6, gsi: 50 }), c = rockMass({ tensile: 2e6, gsi: 25 });
  assert.ok(a.tension > b.tension && b.tension > c.tension);
  assert.ok(a.cohesion > b.cohesion && b.cohesion > c.cohesion);
  assert.ok(b.tension < 0.1 * 2e6, '割れ目のある岩の塊は、割れ目のない岩よりずっと弱い');
  // 片持ちのひさし: 根元の引張応力 3γL²/H が強さに等しい長さ
  const L = overhang(b.tension, 10);
  assert.ok(Math.abs((3 * 26e3 * L * L) / 10 / b.tension - 1) < 1e-12);
});

test('硬い層をはさむ谷: 壁が崩れて谷が広がり、岩と粒の総量が保たれ、硬い層では谷が狭い', () => {
  const v = createValley({ rock: 'layers', rockHaste: 3000 });
  while (v.bedrock.time < 20 * YEAR) v.sediment.step();
  const W = v.walls;
  assert.ok(W.falls > 0 && W.fallen > 0 && W.chipped > 0);
  for (const l of W.ledger()) {
    const into = l.fed + l.made + l.gained - l.worn;
    assert.ok(Math.abs((l.bed + l.water + l.out) / into - 1) < 1e-9);
  }
  for (const list of [v.sediment.top, v.sediment.deep, v.sediment.load]) for (const a of list) assert.ok(a.every((x) => x >= -1e-12 && Number.isFinite(x)));
  assert.ok(v.sediment.rock.every(Number.isFinite));
  // 谷の幅を、壁の岩が硬い層の所と、軟らかい岩の所に分けて比べる
  const { water: w, sediment: s, bedrock: r, nx, ny, dx } = v, hard = [], soft = [];
  for (let y = 5; y < ny - 5; y++) {
    let n = 0, inHard = 0, all = 0;
    for (let x = 0; x < nx; x++) {
      const i = w.at(x, y), cut = r.start[i] - s.rock[i];
      if (cut > 1) n++;
      if (cut > 0.3) { all++; const mid = (r.start[i] + s.rock[i]) / 2; if (mid >= LAYER[0] && mid < LAYER[1]) inHard++; }
    }
    (inHard > all / 2 ? hard : soft).push(n * dx);
  }
  assert.ok(hard.length > 3 && soft.length > 3);
  assert.ok(mean(soft) > 1.5 * mean(hard), `軟らかい岩 ${mean(soft)} m、硬い層 ${mean(hard)} m`);
  assert.ok(mean(soft) > 3 * dx, `谷が広がる ${mean(soft)} m`);
  // 壁が崩れても、硬い層の下流端の急な段は残る
  const floor = (y) => { let a = Infinity; for (let x = 0; x < nx; x++) a = Math.min(a, s.rock[w.at(x, y)]); return a; };
  let steepest = 0, at = 0;
  for (let y = 10; y < ny - 10; y++) if (floor(y) - floor(y + 1) > steepest) { steepest = floor(y) - floor(y + 1); at = y; }
  const top = Math.max(...Array.from({ length: nx }, (_, x) => r.start[w.at(x, at)]).filter((z, x) => Math.abs(x - nx / 2) < 3));
  assert.ok(steepest > 1, `いちばん急な所の落差 ${steepest} m`);
  assert.ok(top >= LAYER[0] - 1 && top < LAYER[1] + 1, `段の位置の元の高さ ${top}`);
});

test('砂利が多いほど、谷は深さに比べて広くなる', () => {
  const ratio = (supply) => {
    const v = createValley({ rock: 'even', supply, rockHaste: 3000 });
    while (v.bedrock.time < 30 * YEAR) v.sediment.step();
    const { widths, depths } = shape(v);
    return { ratio: mean(widths) / mean(depths), width: mean(widths), depth: mean(depths) };
  };
  const few = ratio(0.01), more = ratio(0.05);
  assert.ok(more.ratio > 1.5 * few.ratio, `少ない ${JSON.stringify(few)}、中くらい ${JSON.stringify(more)}`);
  assert.ok(few.depth > more.depth);
});

test('割れ目だらけの高い崖は大きく崩れ、低い崖は崩れない。崩れた土は足元に積もり、総量は保たれる', () => {
  const low = createCliff({ height: 8 });
  low.walls.landslides();
  assert.equal(low.walls.slips.length, 0);
  const high = createCliff({ height: 24 }), { water: w, sediment: s, walls: W, edge } = high;
  W.landslides();
  assert.ok(W.slips.length > 0 && W.slips[0].factor < 1);
  let lowered = 0, piled = 0;
  for (let y = 0; y < w.ny; y++) {
    for (let x = 0; x < w.nx; x++) {
      const i = w.at(x, y);
      if (x < edge && s.rock[i] < 24 - 1e-9) lowered++;
      if (x >= edge && w.z[i] - s.rock[i] > 0.1) piled++;
    }
  }
  assert.ok(lowered > 0 && piled > 0);
  for (const l of W.ledger()) assert.ok(Math.abs(l.bed + l.water + l.out - (l.fed + l.made + l.gained - l.worn)) < 1e-6 * Math.max(1, l.made));
});
