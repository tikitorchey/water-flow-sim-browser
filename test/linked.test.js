import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINKED_BENCHMARKS } from '../src/linked-benchmarks.js';
import { createValley, surface, LAYER } from '../src/linked-scenes.js';

for (const [id, b] of Object.entries(LINKED_BENCHMARKS)) {
  test(`理論と合う: ${b.name}`, () => {
    const { error } = b.run();
    assert.ok(error < b.limit, `${id}: ${error}`);
  });
}

const YEAR = 3.156e7;
/** 谷底（各断面でいちばん低い岩）が削れた深さ */
function cuts({ water: w, sediment: s, bedrock: r, nx, ny }) {
  return Array.from({ length: ny }, (_, y) => {
    let best = 0;
    for (let x = 1; x < nx; x++) if (s.rock[w.at(x, y)] < s.rock[w.at(best, y)]) best = x;
    return r.start[w.at(best, y)] - s.rock[w.at(best, y)];
  });
}

test('谷で、岩と粒の総量が保たれ、値が壊れない（壁・斜面・はがれ・大岩は変えない）', () => {
  const v = createValley({ rockHaste: 3000, walls: null, falls: null, slopes: null, pluck: null, boulders: null });
  while (v.bedrock.time < 3 * YEAR) v.sediment.step();
  assert.ok(v.bedrock.removed > 0);
  for (const l of v.bedrock.ledger()) {
    const into = l.fed + l.made + l.gained - l.worn;
    assert.ok(Math.abs((l.bed + l.water + l.out) / into - 1) < 1e-9);
  }
  const fine = v.bedrock.ledger()[2];
  assert.ok(Math.abs(fine.made - v.bedrock.removed) / v.bedrock.removed < 1e-9, '削れた岩はすべて泥になる');
  for (const list of [v.sediment.top, v.sediment.deep, v.sediment.load]) for (const a of list) assert.ok(a.every((x) => x >= -1e-12 && Number.isFinite(x)));
});

test('砂利を送らなければ、岩は削れない（斜面・はがれ・大岩は変えない。風化した岩の砂利が川に入ると、それが岩を削る。塊のはがれは砂利がなくても起きる）', () => {
  const v = createValley({ supply: 0, rockHaste: 3000, slopes: null, pluck: null, boulders: null });
  while (v.sediment.age < 2e4) v.sediment.step();
  assert.equal(v.bedrock.removed, 0);
});

test('軟らかい岩は硬い層の上面まで掘り下がって止まり、硬い層の下流端に急な段ができる（壁は崩さず、はがれと大岩は入れない）', () => {
  const v = createValley({ rock: 'layers', rockHaste: 3000, walls: null, pluck: null, boulders: null });
  while (v.bedrock.time < 20 * YEAR) v.sediment.step();
  const cut = cuts(v), floor = (y) => { let a = Infinity; for (let x = 0; x < v.nx; x++) a = Math.min(a, v.sediment.rock[v.water.at(x, y)]); return a; };
  const mid = v.nx >> 1, upper = [], above = [];
  for (let y = 2; y < v.ny; y++) {
    const z = surface(mid, y);
    if (z > LAYER[1] + 6) upper.push(cut[y]);
    else if (z > LAYER[1] + 1) above.push(floor(y));
  }
  assert.ok(Math.min(...upper) > 4, `上流の掘り込み ${Math.min(...upper)}`);
  assert.ok(Math.min(...above) > LAYER[1] - 1, `硬い層の上の谷底 ${Math.min(...above)}`);
  let steepest = 0, at = 0;
  for (let y = 10; y < v.ny - 10; y++) if (floor(y) - floor(y + 1) > steepest) { steepest = floor(y) - floor(y + 1); at = y; }
  assert.ok(steepest > 1, `いちばん急な所の落差 ${steepest} m`);
  const z = surface(mid, at);
  assert.ok(z >= LAYER[0] && z < LAYER[1], `段の位置の元の高さ ${z}`);
});
