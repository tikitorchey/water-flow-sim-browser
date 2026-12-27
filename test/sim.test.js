import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine } from '../src/engine.js';
import { Collection } from '../src/collection.js';
import { detectLandforms } from '../src/landforms.js';
import { Power } from '../src/power.js';
import { Simulation } from '../src/sim.js';
import { createTerrain, TABLE_SIZE } from '../src/terrain.js';

const N = 96;
function run(preset, sources, steps, n = N) {
  const sim = new Simulation(createTerrain(preset, n));
  const before = sim.totals();
  sim.setSources(sources);
  sim.step(steps);
  return { sim, before };
}
const ground = (s) => s.rock.map((r, i) => r + s.loose[i]);

/** 傾いた一枚の斜面。上の硬い層と下の軟らかい層を切り替えて比べる */
function slope(erod, tan) {
  const n = 64, size = n * n, rock = new Float64Array(size);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) rock[y * n + x] = 4 + (n - y) * 0.35 + Math.abs(x - 32) * 0.05;
  return {
    n, rock, offset: new Float32Array(size), vary: new Float32Array(size).fill(1),
    erod: new Float32Array(TABLE_SIZE).fill(erod), tan: new Float32Array(TABLE_SIZE).fill(tan),
  };
}
function carve(erod, tan) {
  const sim = new Simulation(slope(erod, tan));
  sim.setSources([{ x: 32, y: 10, rate: 0.4 }]);
  sim.step(4000);
  return sim;
}
/** 最も急な斜面の落差（1マスあたり） */
function steepest(sim) {
  const g = ground(sim);
  let max = 0;
  for (let y = 12; y < 50; y++) for (let x = 1; x < 63; x++) max = Math.max(max, Math.abs(g[y * 64 + x] - g[y * 64 + x + 1]));
  return max;
}

test('水と土砂の総量が保たれる', () => {
  const { sim, before } = run('alternating', [{ x: 48, y: 42, rate: 0.4 }], 5000);
  const after = sim.totals();
  assert.ok(sim.sedimentOut > 0, '域外へ土砂が出ている');
  assert.ok(Math.abs(after.water) < sim.waterIn * 1e-6);
  assert.ok(Math.abs(after.solid - before.solid) < before.solid * 1e-9);
  assert.ok(sim.rock.every((v) => Number.isFinite(v)));
});

test('水源がなければ地形は変わらない', () => {
  const { sim } = run('soft', [], 500);
  assert.equal(sim.stats().removed, 0);
});

test('水量が多いほど多く削れる', () => {
  const small = run('alternating', [{ x: 48, y: 42, rate: 0.08 }], 3000).sim.stats();
  const large = run('alternating', [{ x: 48, y: 42, rate: 1 }], 3000).sim.stats();
  assert.ok(large.removed > small.removed * 1.5, `${large.removed} / ${small.removed}`);
});

test('水源の位置で谷の場所が変わる', () => {
  const west = run('alternating', [{ x: 34, y: 46, rate: 0.4 }], 2000).sim;
  const east = run('alternating', [{ x: 62, y: 46, rate: 0.4 }], 2000).sim;
  const centre = (s) => {
    let sum = 0, total = 0;
    ground(s).forEach((g, i) => { const c = Math.max(0, s.initial[i] - g); sum += c * (i % N); total += c; });
    return sum / total;
  };
  assert.ok(centre(west) + 5 < centre(east), `${centre(west)} / ${centre(east)}`);
});

test('硬い岩は削れにくく、崖として残る', () => {
  const hard = carve(0.1, 6), soft = carve(1, 0.75);
  assert.ok(soft.stats().removed > hard.stats().removed);
  assert.ok(steepest(hard) > steepest(soft) * 1.3, `${steepest(hard)} / ${steepest(soft)}`);
});

test('巻き戻すと過去の地形に戻り、そこから再開できる', () => {
  let last;
  const engine = new Engine((m) => { if (m.type === 'frame') { last = m; engine.buffers.push(m); } });
  engine.handle({ type: 'init', preset: 'alternating', sources: [{ x: 128, y: 112, rate: 0.4 }] });
  engine.handle({ type: 'rate', rate: 1e6 });
  engine.handle({ type: 'play', playing: true });
  let now = 0;
  while (engine.sim.steps < 1000) engine.tick((now += 50), () => performance.now());
  const present = engine.sim.steps;
  engine.handle({ type: 'seek', index: 0 });
  engine.tick((now += 50), () => performance.now());
  assert.equal(last.steps, 0);
  assert.ok(last.deepest < 1e-4);
  assert.equal(engine.history.at(-1).steps, present, '現在の地形も残っている');
  engine.handle({ type: 'seek', index: 2 });
  engine.handle({ type: 'play', playing: true });
  assert.equal(engine.sim.steps, 400);
  assert.equal(engine.history.length, 3);
});

test('山と岩に応じて、できた地形を見分ける', () => {
  const found = (preset) => {
    const { sim } = run(preset, [{ x: 128, y: 112, rate: 0.45 }], 2400, 256);
    return detectLandforms(sim).map((l) => l.id);
  };
  assert.deepEqual(detectLandforms(new Simulation(createTerrain('plateau'))), [], '水を流す前は何も見つからない');
  const plateau = found('plateau'), soft = found('soft');
  for (const id of ['valley', 'gorge', 'cliff', 'fan']) assert.ok(plateau.includes(id), id);
  assert.ok(soft.includes('valley') && soft.includes('fan'));
  assert.ok(!soft.includes('cliff'), '軟らかい山に崖は残らない');
});

test('水の力は置くと減り、時間が進むと回復する', () => {
  const p = new Power(true);
  assert.ok(p.pay(1));
  assert.equal(p.value, 20);
  assert.equal(p.pay(0.45), false);
  assert.equal(p.value, 20, '払えないときは減らない');
  p.advance(1000);
  assert.equal(p.value, 30);
  p.advance(200);
  assert.equal(p.value, 30, '巻き戻しでは回復しない');
  assert.equal(p.cost(0.08, 1), 0, '減らすのは無料');
  assert.ok(new Power(false, 0).pay(1), '制限なしならいつでも置ける');
});

test('図鑑は地形ごと、山ごとに最初の1回だけ記録する', () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const c = new Collection(storage), valley = { id: 'valley', x: 1, y: 2, size: 100, steps: 200 };
  assert.equal(c.add('soft', valley), 'new');
  assert.equal(c.add('soft', valley), null);
  assert.equal(c.add('plateau', valley), 'place');
  assert.deepEqual(new Collection(storage).entries, c.entries);
  assert.equal(new Collection(null).add('soft', valley), 'new', '保存できない環境でも動く');
});
