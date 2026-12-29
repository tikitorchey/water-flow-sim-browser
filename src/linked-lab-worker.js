// linked-lab.html の計算役。谷を流す役と、答え合わせをする役を、別々の Worker として使う。

import { LINKED_BENCHMARKS, wearPerKm } from './linked-benchmarks.js';
import { createValley } from './linked-scenes.js';

let scene = null, ready = true, playing = true;

function frame() {
  const { water: w, sediment: s, bedrock: r, nx, ny } = scene, size = nx * ny;
  const depth = new Float32Array(size), thick = new Float32Array(size), ground = new Float32Array(size), cut = new Float32Array(size);
  const hard = new Uint8Array(size), mix = new Float32Array(size * 3);
  const O = scene.boulders, rocks = O ? new Float32Array(size) : null, cover = O ? new Float32Array(size) : null, sizes = O ? new Float32Array(size) : null;
  const F = scene.falls, lips = F ? new Float32Array(size) : null;
  let count = 0, highest = 0;
  const strata = scene.world.strata;
  let deepest = 0;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = w.at(x, y), k = y * nx + x, a = s.sample(x, y);
      depth[k] = w.h[i]; ground[k] = w.z[i]; thick[k] = a.thickness; cut[k] = r.start[i] - s.rock[i];
      hard[k] = strata.tensile(x, y, s.rock[i]) > 4e6 ? 1 : 0;
      if (cut[k] > deepest) deepest = cut[k];
      mix.set(a.mix, k * 3);
      if (O && O.cover[i] > 0) { rocks[k] = O.thick[i]; cover[k] = O.cover[i]; sizes[k] = O.at(i).biggest; }
      if (F && F.drop[i] > 0) { lips[k] = F.drop[i]; if (F.drop[i] >= 1) { count++; highest = Math.max(highest, F.drop[i]); } }
    }
  }
  ready = false;
  const W = scene.walls;
  // 谷の幅: 岩が1 m以上削れた幅の、断面ごとの平均（上流端と下流端の近くは除く）
  let wide = 0;
  for (let y = 5; y < ny - 5; y++) for (let x = 0; x < nx; x++) if (cut[y * nx + x] > 1) wide++;
  self.postMessage({
    type: 'frame', nx, ny, dx: scene.dx, depth, thick, ground, cut, hard, mix, deepest,
    flood: s.age, years: r.time / 3.156e7, date: scene.world.date / 3.156e7, slowed: r.slowed, removed: r.removed, ledger: scene.world.ledger(),
    width: (wide * scene.dx) / (ny - 10),
    walls: W && { falls: W.falls, fallen: W.fallen, chipped: W.chipped, slips: W.slips.length, slid: W.slid },
    hills: scene.slopes && { weathered: scene.slopes.weathered, faced: scene.slopes.faced, fallen: scene.slopes.fallen, falls: scene.slopes.falls, toRiver: scene.slopes.crept + scene.slopes.washed },
    lips, drops: F && { count, highest, removed: F.removed, fallen: F.fallen, falls: F.falls },
    rocks, cover, sizes,
    blocks: scene.pluck && { rows: scene.pluck.rows, removed: scene.pluck.removed },
    boulders: O && { stock: O.stock(), entered: O.entered, exited: O.exited, worn: O.worn, biggest: O.biggest, sizes: O.stock(true) },
  }, [depth.buffer, thick.buffer, ground.buffer, cut.buffer, hard.buffer, mix.buffer, ...(lips ? [lips.buffer] : []), ...(O ? [rocks.buffer, cover.buffer, sizes.buffer] : [])]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') {
    scene = { ...createValley({ ...data, walls: data.walls ? { gsi: data.gsi } : null, falls: data.falls ? {} : null, slopes: data.slopes === false ? null : {}, pluck: data.blocks === false ? null : {}, boulders: data.blocks === false ? null : {} }), rock: data.rock };
    const { water: w, nx, ny } = scene, start = new Float32Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) start[y * nx + x] = scene.bedrock.start[w.at(x, y)];
    // 断面に描く硬い層の下面と上面（m）。硬い層がない地層では送らない
    const St = scene.world.strata, hardLo = new Float32Array(nx * ny).fill(NaN), hardHi = new Float32Array(nx * ny).fill(NaN);
    let any = false;
    if (St.column) {
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        for (const [r, lo, hi] of St.column(x, y)) if (r.tensile > 4e6) { hardLo[y * nx + x] = Math.max(lo, -1e4); hardHi[y * nx + x] = Math.min(hi, 1e4); any = true; }
      }
    }
    self.postMessage({ type: 'start', start, hard: any ? { lo: hardLo, hi: hardHi } : null });
    ready = true; frame();
  } else if (data.type === 'play') playing = data.playing;
  else if (data.type === 'drawn') ready = true;
  else if (data.type === 'check') {
    for (const [id, b] of Object.entries(LINKED_BENCHMARKS)) self.postMessage({ type: 'result', id, ...b.run() });
    self.postMessage({ type: 'wear', list: [1, 2, 5, 10, 20].map((m) => [m, wearPerKm(m * 1e6)]) });
  }
};

(function loop() {
  if (scene && playing && ready) {
    const end = performance.now() + 40;
    do scene.sediment.step(); while (performance.now() < end);
    frame();
  }
  setTimeout(loop, scene && playing ? 0 : 30);
})();
