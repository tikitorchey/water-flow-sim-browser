import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bedload, fallSpeed } from '../src/sediment.js';
import { moundRoundness, SEDIMENT_BENCHMARKS } from '../src/sediment-benchmarks.js';
import { createScene } from '../src/sediment-scenes.js';

for (const [id, b] of Object.entries(SEDIMENT_BENCHMARKS)) {
  test(`理論解と合う: ${b.name}`, () => {
    const { error } = b.run();
    assert.ok(error < b.limit, `${id}: ${error}`);
  });
}

test('早回しの倍率を変えても、川が選ぶ勾配は変わらない', () => {
  const slow = SEDIMENT_BENCHMARKS.slope.run({ haste: 10 }).slope, fast = SEDIMENT_BENCHMARKS.slope.run({ haste: 40 }).slope;
  assert.ok(Math.abs(slow / fast - 1) < 0.02, `${slow} / ${fast}`);
});

test('急な坂では、坂の効果を含む理論どおりの勾配に落ち着く', () => {
  const { slope, want } = SEDIMENT_BENCHMARKS.slope.run({ supply: 0.2, start: 0.1, haste: 5 });
  assert.ok(want > 0.1, String(want));
  assert.ok(Math.abs(slope / want - 1) < 0.05, `${slope} / ${want}`);
});

test('粒は大きいほど速く沈み、弱い流れでは転がらない', () => {
  assert.ok(fallSpeed(0.03) > fallSpeed(0.0005) && fallSpeed(0.0005) > fallSpeed(0.00003));
  assert.equal(bedload(0.01, 0.03), 0);
  assert.ok(bedload(0.1, 0.03) > 0);
});

test('格子の向きで、積もる山の広がり方が大きく変わらない', () => {
  const { difference } = moundRoundness();
  assert.ok(difference < 0.08, String(difference));
});

test('谷の出口で、粒ごとの総量が保たれ、泥がいちばん遠くへ行く', () => {
  const { water: w, sediment: s, n, mouth } = createScene('fan', { flow: 200, supply: 2, mix: [0.3, 0.4, 0.3], haste: 40 });
  while (s.age < 5e4) s.step();
  for (const { bed, water, out, fed } of s.ledger()) {
    assert.ok(fed > 0);
    assert.ok(Math.abs((bed + water + out) / fed - 1) < 1e-9);
  }
  const far = s.grains.map((_, k) => {
    let sum = 0, all = 0;
    for (let y = mouth; y < n; y++) {
      for (let x = 0; x < n; x++) { const m = s.top[k][w.at(x, y)] + s.deep[k][w.at(x, y)]; sum += m * (y - mouth); all += m; }
    }
    return sum / all;
  });
  assert.ok(far[2] > far[0] * 1.2 && far[2] > far[1] * 1.2, far.join(' / '));
  for (const list of [s.top, s.deep, s.load]) for (const a of list) assert.ok(a.every((v) => v >= -1e-12 && Number.isFinite(v)));
});
