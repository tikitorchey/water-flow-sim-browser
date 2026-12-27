// 小さな地形の実験室の場面。滝つぼと甌穴は、岩・砂利・水の設定が違うだけで、計算は同じもの。

import { GRAVITY, Grinder, fallSpeed } from './grinding.js';

/** 滝つぼ。平らな岩に、砂利まじりの滝が落ちる。water: m³/s、sand: kg/s */
export function createPool({ water, drop, brink, size, sand, strength, dx, radius, depth, layer, ...rest }) {
  const speed = Math.sqrt(brink * brink + 2 * GRAVITY * drop), jet = Math.sqrt(water / (Math.PI * speed)), core = 13.52 * jet;
  const nr = Math.round(radius / dx), rockRows = Math.round(depth / dx) + 1, nz = rockRows + Math.round(layer / dx);
  // 噴流のかき混ぜの強さ。円い噴流の実験から知られた値（Schlichting）で、芯が残る区間では深さに比例して育つ
  const mix = 0.0161 * Math.sqrt(water * speed);
  // 格子の上で、流量がちょうど water になるようにそろえる
  let area = 0; for (let i = 0; i < nr; i++) area += share(i, jet / dx) * Math.PI * (2 * i + 1) * dx * dx;
  const g = new Grinder({
    nr, nz, dx, rockRows, size, strength, closed: true, feed: sand / 2650,
    flow: { nu: (x) => mix * Math.max(0.05, Math.min(1, x / core)), inlet: (r) => (share(Math.floor(r / dx), jet / dx) * water) / area },
    enter: (rnd) => [jet * Math.sqrt(rnd()), nz * dx - size / 2 - 1e-6, speed], ...rest,
  });
  Object.assign(g, { kind: 'pool', jet, speed, reach: jet });
  g.edge();
  return g;
}
/** 半径 r（マス単位）の円が、i 番目の輪に占める割合 */
const share = (i, r) => Math.max(0, Math.min(1, (r * r - i * i) / (2 * i + 1)));

/** 甌穴。川底のくぼみの上を、回る流れが通る。spin: 渦のふちの速さ、stones: 穴に入っている石の数。飛び出した分は、川が代わりを落とす */
export function createPothole({ spin, size, stones, strength, grows = false, dx, radius, depth, start, startDepth = start / 2, ...rest }) {
  const nr = Math.round(radius / dx), rockRows = Math.round(depth / dx) + 1;
  const g = new Grinder({ nr, nz: rockRows, dx, rockRows, size, strength, closed: false, feed: 0, flow: { nu: 1 }, enter: (rnd) => [Math.max(0, g.mouth - size / 2) * Math.sqrt(rnd()), rockRows * dx - size / 2 - 1e-6, fallSpeed(size)], ...rest });
  g.carve((r, z) => z < -startDepth * Math.max(0, 1 - (r / start) ** 2));
  g.follow = () => {
    // 渦の芯の大きさ。川の側で決まり一定とみなすか（grows: false）、穴の口いっぱいに広がるとみなすか
    // 芯の外では、速さは中心からの距離に反比例する（ランキン渦）。かき混ぜの強さは、芯の速さと大きさに比例する
    const s = g.shape(), R = Math.max(s.mouth, dx);
    if (g.mouth && Math.abs(R - g.mouth) < 0.25 * dx) return;
    g.mouth = R;
    const core = grows ? R : start;
    g.flow.setViscosity(MIX * spin * core);
    g.flow.setTop(null, (r) => (r > R + dx / 2 ? 0 : spin * Math.min(r / core, core / r)));
  };
  g.follow();
  const step = g.step.bind(g);
  g.owed = stones;
  g.step = () => { if (g.steps % 20 === 0) { g.follow(); if (g.time > 1) g.owed = Math.max(0, stones - g.count); } return step(); };
  return Object.assign(g, { kind: 'pothole', spin });
}
const MIX = 0.01;
