import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chip, profile, Rock } from '../src/rock.js';
import { gravelCapacity, ROCK_BENCHMARKS } from '../src/rock-benchmarks.js';
import { createChannel, findDrops, ROCKS } from '../src/rock-scenes.js';
import { Water } from '../src/water.js';

const run = (options, time) => {
  const scene = createChannel({ width: 0.05, bundle: 1 / 3, ...options });
  while (scene.water.time < time) scene.rock.step();
  return scene;
};
const pools = (scene) => findDrops(scene, scene.water.ny >> 1);

for (const [id, b] of Object.entries(ROCK_BENCHMARKS)) {
  test(`既存の式と合う: ${b.name}`, () => {
    const { error } = b.run();
    assert.ok(error < b.limit, `${id}: ${error}`);
  });
}

test('砂利に覆われた川底で運べる量は、動き出しに十分な強さがあれば、実験式の3倍以内に収まる', () => {
  for (const [slope, depth] of [[0.01, 0.5], [0.02, 0.4]]) {
    const { ratio } = gravelCapacity(slope, depth);
    assert.ok(ratio > 1 / 3 && ratio < 3, String(ratio));
  }
});

test('流速の分布を深さ方向に平均すると、水の計算の流速に一致する', () => {
  let sum = 0;
  const n = 20000;
  for (let k = 0; k < n; k++) sum += profile(0.5, 2, 0.12, (0.5 * (k + 0.5)) / n) / n;
  assert.ok(Math.abs(sum - 1) < 0.01, String(sum));
});

test('削れた体積は、当たったエネルギーと岩の強さだけで決まる', () => {
  const { water: w, rock: r } = run({ slope: 0.195, gravel: 3.3 }, 20);
  let energy = 0, lost = 0;
  for (let x = 0; x < w.nx; x++) { const i = w.at(x, 0); energy += r.hits[i]; lost += r.start[i] - r.rock[i]; }
  assert.ok(energy > 0);
  assert.ok(Math.abs((lost * w.dx ** 2) / (energy * chip(0.32e6) * r.haste) - 1) < 1e-9);
  assert.equal(chip(1e6) / chip(2e6), 4);
});

test('平らな岩から段差の列が生まれ、砂利の総量は保たれる', () => {
  const scene = run({ slope: 0.195, gravel: 3.3 }, 140), found = pools(scene);
  assert.ok(found.length >= 6, `段差 ${found.length}`);
  assert.ok(Math.max(...found.map((d) => d.drop)) > 0.2);
  const { fed, rest, moving, out } = scene.rock.ledger();
  assert.ok(Math.abs((rest + moving + out) / fed - 1) < 1e-9);
});

test('砂利がなければ岩は削れず、緩い流れでは段差の列はできない', () => {
  assert.equal(run({ slope: 0.195, gravel: 0 }, 10).rock.worn, 0);
  assert.ok(pools(run({ slope: 0.01, gravel: 1 }, 140)).length <= 1);
});

test('砂利が岩を覆う効果を外すと、段差の列にならない', () => {
  const scene = createChannel({ width: 0.05, bundle: 1 / 3, slope: 0.195, gravel: 3.3 });
  scene.rock.covered = () => 0;
  while (scene.water.time < 140) scene.rock.step();
  assert.ok(pools(scene).length <= 4, `段差 ${pools(scene).length}`);
});

test('硬い層は、軟らかい層より削れにくい', () => {
  const soft = run({ slope: 0.195, gravel: 3.3 }, 60).rock.worn, mixed = run({ slope: 0.195, gravel: 3.3, strength: ROCKS.layers[1] }, 60).rock.worn;
  assert.ok(mixed < soft * 0.85, `${mixed} / ${soft}`);
});

test('粒より狭いくぼみには、粒は入らない', () => {
  const nx = 40, bed = new Float64Array(nx);
  bed[20] = -0.1;
  const water = new Water({ nx, ny: 1, dx: 0.005, bed }), rock = new Rock(water, { size: 0.024, strength: 1e6 });
  assert.ok(rock.skin[water.at(20, 0)] > -0.002);
  assert.equal(rock.skin[water.at(5, 0)], 0);
});
