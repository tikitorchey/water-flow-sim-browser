import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Reach, River, strickler } from '../src/bank.js';
import { PUBLISHED, plainSlope, SLOPE_BENCHMARKS, weakest } from '../src/slope-benchmarks.js';
import { BankScene, CliffScene, MountainScene } from '../src/slope-scenes.js';

for (const [id, b] of Object.entries(SLOPE_BENCHMARKS)) {
  test(`理論解と合う: ${b.name}`, () => {
    const { error } = b.run();
    assert.ok(error < b.limit, `${id}: ${error}`);
  });
}

test('論文で公表されている斜面の安全率と合う', () => {
  for (const p of PUBLISHED) assert.ok(Math.abs(weakest(plainSlope(p)) / p.want - 1) < 0.03, p.source);
});

test('地下水が上がると、斜面は崩れやすくなる', () => {
  const dry = plainSlope(PUBLISHED[1]), wet = plainSlope(PUBLISHED[1]);
  wet.table.set(wet.z);
  assert.ok(weakest(wet) < 0.8 * weakest(dry));
});

test('大雨で崖が崩れ、土は止まる。雨がなければ崩れない', () => {
  const run = (rain) => { const s = new CliffScene({ cohesion: 30, rain, river: false }); while (s.hill.time < 3600 * 32 && s.slides.length < 3) s.step(); return s; };
  assert.equal(run(0).slides.length, 0);
  const wet = run(30);
  assert.ok(wet.slides.length > 0 && wet.slides[0].volume > 1000);
  const { hill } = wet;
  while (hill.flow) hill.slide(1);
  assert.ok(hill.z.every(Number.isFinite) && hill.debris.every((v) => v >= -1e-9));
});

test('砂利の総量は保たれ、弱い岸は広がり、木の根のある岸は保つ', () => {
  const run = (bank) => {
    const s = new BankScene({ bank, slope: 0.006, flow: 100 }), before = s.river.volume(), width = s.span();
    while (s.river.age < 86400 * 3) s.step();
    assert.ok(Math.abs(s.river.volume() / before - 1) < 1e-9);
    return s.span() / width;
  };
  assert.ok(run('bare') > 1.3);
  assert.ok(run('tree') < 1.1);
});

test('つながった川の区間は、決めた水量を保つ', () => {
  const nx = 6, ny = 8, dx = 4, slope = 0.004;
  const w = new Reach({ nx, ny, dx, bed: Float64Array.from({ length: nx * ny }, (_, i) => (nx - (i % nx)) * dx * slope), manning: strickler(0.03), slope, flow: 40 });
  w.fill(() => 0.5, () => 1);
  w.runUntil(2000);
  assert.ok(Math.abs(w.discharge() / 40 - 1) < 0.01);
  assert.ok(new River(w, { grain: 0.03 }).width() === ny * dx);
});

test('山の土の収支が合い、隆起と侵食がつり合いに近づく', () => {
  const s = new MountainScene({ runoff: 3, uplift: 5e-4, n: 48 }), before = s.land.volume();
  for (let k = 0; k < 600; k++) s.step();
  const { land } = s, change = land.volume() - before;
  assert.ok(Math.abs((land.lifted - land.gone) / change - 1) < 1e-6, `${land.lifted - land.gone} / ${change}`);
  const { lifted, gone } = land;
  for (let k = 0; k < 200; k++) s.step();
  assert.ok((land.gone - gone) / (land.lifted - lifted) > 0.8);
});
