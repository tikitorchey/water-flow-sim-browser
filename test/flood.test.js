import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createValley } from '../src/linked-scenes.js';

const YEAR = 3.156e7;

/** 谷を、岩の時間（洪水の時間）で years 年まで進める */
function run(v, years) { while (v.world.time < years * YEAR) v.sediment.step(); return v; }

test('洪水の割合: 1 なら暦の時計は洪水の時計と同じで、結果も 0.0.8 と変わらない', () => {
  const a = run(createValley({ rock: 'caprock', rockHaste: 3000 }), 0.5), b = run(createValley({ rock: 'caprock', rockHaste: 3000, flood: 1 }), 0.5);
  assert.equal(a.world.date, a.world.time);
  for (let i = 0; i < a.sediment.rock.length; i++) assert.equal(a.sediment.rock[i], b.sediment.rock[i]);
});

test('洪水の割合: 暦の時間は洪水の時間 ÷ 割合。雨と風化は暦の時間だけ進み、川の時間は変わらない', () => {
  const v = run(createValley({ rock: 'caprock', rockHaste: 3000, flood: 0.1 }), 0.5), { world: W, slopes: S } = v;
  assert.ok(Math.abs(W.date / W.time - 10) < 1e-9);
  // 斜面と雨は暦の時計で0.25年ごとに動く。動かしていない残りは1回分より短い
  assert.ok(S.time <= W.date + 1 && W.date - S.time < S.every + 1e-6 * YEAR);
  assert.ok(S.time > 4 * YEAR);
  assert.throws(() => createValley({ flood: 0 }));
});
