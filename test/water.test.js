import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BENCHMARKS, roundness, slopeFlow } from '../src/benchmarks.js';
import { createTerrain } from '../src/terrain.js';
import { Water } from '../src/water.js';

for (const [id, b] of Object.entries(BENCHMARKS)) {
  test(`理論解と合う: ${b.name}`, () => {
    const { error } = b.run();
    assert.ok(error < b.limit, `${id}: ${error}`);
  });
}

test('マスを細かくすると理論解に近づく', () => {
  for (const id of ['dryDam', 'wetDam', 'bowl']) {
    const coarse = BENCHMARKS[id].run(50).error, fine = BENCHMARKS[id].run(100).error;
    assert.ok(fine < coarse * 0.6, `${id}: ${coarse} → ${fine}`);
  }
});

test('坂の流速がマニング則と合う（緩やかな流れから急流まで）', () => {
  for (const slope of [0.001, 0.05, 0.5]) {
    const { got, want } = slopeFlow(slope, 5);
    assert.ok(Math.abs(got / want - 1) < 0.01, `勾配${slope}: ${got} / ${want}`);
  }
});

test('格子の向きで広がり方が変わらない', () => {
  assert.ok(roundness().difference < 0.03);
});

/** プロトの山に毎秒100 m³の水を流す */
function mountain(seconds) {
  const n = 128, dx = 32, w = new Water({ nx: n, ny: n, dx, bed: createTerrain('soft', n).rock.map((v) => v * dx) });
  w.setSources([{ x: 64, y: 56, rate: 100 }]);
  w.runUntil(seconds);
  return w;
}

test('山を流れても水の総量が保たれ、水深は負にならない', () => {
  const w = mountain(3600);
  assert.ok(Math.abs(w.volume() + w.volumeOut - w.volumeIn) < w.volumeIn * 1e-9);
  assert.ok(Math.abs(w.volumeIn - 100 * 3600) < 1e-3);
  assert.ok(w.volumeOut > 0, '縁から流れ出ている');
  assert.ok(w.h.every((h) => h >= 0 && Number.isFinite(h)));
});

test('乾いた所の計算を省いても結果は同じ', () => {
  const fast = mountain(900), full = new Water({ nx: 128, ny: 128, dx: 32, bed: createTerrain('soft', 128).rock.map((v) => v * 32) });
  const step = full.stableStep.bind(full);
  full.stableStep = () => { // 範囲を常に全体にする
    const dt = step();
    for (const r of [full.row, full.col]) { r.lo.fill(0); r.hi.fill(127); }
    return dt;
  };
  full.setSources([{ x: 64, y: 56, rate: 100 }]);
  full.runUntil(900);
  assert.equal(fast.steps, full.steps);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) assert.ok(Math.abs(fast.h[fast.at(x, y)] - full.h[full.at(x, y)]) < 1e-9);
});
