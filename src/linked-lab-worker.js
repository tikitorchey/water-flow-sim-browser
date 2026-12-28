// linked-lab.html の計算役。谷を流す役と、答え合わせをする役を、別々の Worker として使う。

import { LINKED_BENCHMARKS, wearPerKm } from './linked-benchmarks.js';
import { createValley, ROCKS } from './linked-scenes.js';

let scene = null, ready = true, playing = true;

function frame() {
  const { water: w, sediment: s, bedrock: r, nx, ny } = scene, size = nx * ny;
  const depth = new Float32Array(size), thick = new Float32Array(size), ground = new Float32Array(size), cut = new Float32Array(size);
  const hard = new Uint8Array(size), mix = new Float32Array(size * 3);
  const strength = ROCKS[scene.rock].strength;
  let deepest = 0;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = w.at(x, y), k = y * nx + x, a = s.sample(x, y);
      depth[k] = w.h[i]; ground[k] = w.z[i]; thick[k] = a.thickness; cut[k] = r.start[i] - s.rock[i];
      hard[k] = strength(x, y, s.rock[i]) > 4e6 ? 1 : 0;
      if (cut[k] > deepest) deepest = cut[k];
      mix.set(a.mix, k * 3);
    }
  }
  ready = false;
  self.postMessage({
    type: 'frame', nx, ny, dx: scene.dx, depth, thick, ground, cut, hard, mix, deepest,
    flood: s.age, years: r.time / 3.156e7, slowed: r.slowed, removed: r.removed, ledger: r.ledger(),
  }, [depth.buffer, thick.buffer, ground.buffer, cut.buffer, hard.buffer, mix.buffer]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') {
    scene = { ...createValley(data), rock: data.rock };
    const { water: w, nx, ny } = scene, start = new Float32Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) start[y * nx + x] = scene.bedrock.start[w.at(x, y)];
    self.postMessage({ type: 'start', start });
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
