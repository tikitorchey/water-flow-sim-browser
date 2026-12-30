import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Nest } from '../src/nest.js';
import { createRange } from '../src/range-scenes.js';

/** 小さな山地に、いちばん大きな川をまたぐ窓を入れる */
function setup() {
  const r = createRange({ nx: 40, ny: 30, dx: 160 });
  r.run(60000, 500);
  r.route();
  let x0 = 1, most = 0;
  for (let x = 2; x < r.nx - 3; x++) { const i = 17 * r.nx + x; if (r.area[i] > most) { most = r.area[i]; x0 = x; } }
  const nest = new Nest(r, { x0: x0 - 1, y0: 18, cols: 3, rows: 2, ratio: 10, interval: 20 });
  return { r, nest };
}
/** 粗い計算の体積（窓のマスを除く）と、窓の細かい計算の体積の和 */
const inner = (r, nest) => { let v = 0; for (let i = 0; i < r.z.length; i++) if (!r.fixed[i] && !r.frozen[i]) v += r.z[i]; return v * r.dx ** 2 + nest.volume(); };

test('窓: 外から流れ込む川が、窓の縁に水源として入り、窓の粗いマスの高さは細かいマスの川筋（いちばん低い所）になる', () => {
  const { r, nest } = setup();
  nest.run(40);
  assert.ok(nest.entering.count >= 1 && nest.entering.water > 0.1, `入口 ${nest.entering.count}、水 ${nest.entering.water}`);
  const { water: w } = nest.patch;
  for (const k of nest.cells) {
    const cy = ((k / r.nx) | 0) - nest.y0;
    let low = Infinity;
    const cx = (k % r.nx) - nest.x0;
    for (let y = cy * 10; y < cy * 10 + 10; y++) for (let x = cx * 10; x < cx * 10 + 10; x++) if (x > 0 && y > 0 && x < nest.nx - 1 && y < nest.ny - 1) low = Math.min(low, w.z[w.at(x, y)]);
    assert.equal(r.z[k], low);
  }
});

test('窓: 粗い計算と窓を合わせた体積が保たれる（隆起 − 海へ出た分、まだ渡していない土砂を除く）', () => {
  const { r, nest } = setup();
  const v0 = inner(r, nest), l0 = r.lifted, g0 = r.gone;
  nest.run(60);
  const pending = r.extra.reduce((a, b) => a + b, 0) * nest.interval; // 次の粗い計算で入る土砂
  const change = inner(r, nest) + pending - v0, expect = (r.lifted - l0) + nest.lifted - (r.gone - g0) + nest.short;
  assert.ok(Math.abs(change - expect) < 1e-6 * Math.max(1, r.lifted - l0), `${change} vs ${expect}`);
});

test('窓: 下流の粗いマスが下がると、窓から出ていく縁の高さも下がる', () => {
  const { r, nest } = setup();
  nest.run(20);
  const { water: w } = nest.patch;
  const exit = () => { let lo = Infinity; for (let x = 0; x < nest.nx; x++) lo = Math.min(lo, w.z[w.at(x, nest.ny - 1)]); return lo; };
  const before = exit();
  for (let x = nest.x0 - 1; x <= nest.x0 + nest.cols; x++) r.z[20 * r.nx + x] -= 10; // 窓のすぐ下流を 10 m 下げる
  nest.edges(0);
  assert.ok(exit() < before - 3, `${before.toFixed(2)} → ${exit().toFixed(2)}`);
});
