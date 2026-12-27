import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DETAIL_BENCHMARKS, POOL_RUNS } from '../src/detail-benchmarks.js';
import { createPool, createPothole } from '../src/detail-scenes.js';

for (const [id, b] of Object.entries(DETAIL_BENCHMARKS)) {
  test(`理論や実験と合う: ${b.name}`, () => {
    const { error } = b.run();
    assert.ok(error < b.limit, `${id}: ${error}`);
  });
}

const pool = (more) => createPool({ ...POOL_RUNS[0].setup, dx: 0.004, pace: 2e-3, ...more });
const solid = (g) => g.rock.reduce((s, v, c) => s + v * 2 * Math.PI * ((c % g.nr) + 0.5) * g.dx ** 3, 0);

test('滝つぼ: 水槽実験と近い深さになり、岩と粒の収支が合う', () => {
  const g = pool(), before = solid(g);
  while (g.age < 13 * 3600) g.step();
  const { depth } = g.shape();
  assert.ok(Math.abs(depth / 0.144 - 1) < 0.35, String(depth)); // 実験は 14.4 cm
  assert.ok(Math.abs((before - solid(g)) / g.eroded - 1) < 1e-6);
  assert.equal(g.fed, g.count + g.left);
  for (const a of [g.rock, g.flow.u, g.flow.w, g.pos.subarray(0, g.count * 3)]) assert.ok(a.every(Number.isFinite));
});

test('滝つぼ: 砂利がなければ、水だけでは削れない', () => {
  const g = pool({ sand: 0 });
  while (g.time < 5) g.step();
  assert.equal(g.eroded, 0);
});

test('甌穴: 石がなければ削れず、石があれば深くなる', () => {
  const make = (stones) => createPothole({ spin: 6, size: 0.02, stones, strength: 7e6, start: 0.2, dx: 0.04, radius: 0.9, depth: 1.2, pace: 4e-3 });
  const empty = make(0), full = make(60), first = full.shape().volume;
  while (empty.time < 5) empty.step();
  while (full.time < 25) full.step();
  assert.equal(empty.eroded, 0);
  assert.ok(full.shape().volume > first * 1.5, `${first} → ${full.shape().volume}`);
  assert.equal(full.count, 60);
});
