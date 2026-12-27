// rock-lab.html の計算役。

import { gravelCapacity, ROCK_BENCHMARKS } from './rock-benchmarks.js';
import { createChannel, findDrops, ROCKS, SLOPES } from './rock-scenes.js';

let scene = null, ready = true, playing = true, pace = 3, last = 0;

function frame() {
  const { water: w, rock: r } = scene, { nx, ny } = w, size = nx * ny;
  const cut = new Float32Array(size), rest = new Float32Array(size), bare = new Float32Array(size), surface = new Float32Array(size), depth = new Float32Array(size);
  let covered = 0;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = w.at(x, y), k = y * nx + x;
      bare[k] = r.rock[i]; cut[k] = r.start[i] - r.rock[i]; rest[k] = r.rest[i] / r.solid;
      depth[k] = w.h[i]; surface[k] = w.z[i] + w.h[i];
      covered += r.covered(i) / size;
    }
  }
  const stones = new Float32Array(r.count * 3);
  for (let n = 0; n < r.count; n++) stones.set([r.px[n], r.py[n], r.pz[n]], n * 3);
  const drops = Array.from({ length: ny }, (_, y) => findDrops(scene, y));
  ready = false;
  self.postMessage({
    type: 'frame', nx, ny, dx: w.dx, size: r.size, slope: scene.slope, cut, rest, bare, surface, depth, stones, drops, covered,
    age: w.time * r.haste, mean: r.worn / (size * w.dx ** 2), ledger: r.ledger(),
  }, [cut, rest, bare, surface, depth, stones].map((a) => a.buffer));
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') {
    scene = createChannel({ slope: SLOPES[data.slope][1], gravel: data.gravel, strength: ROCKS[data.rock][1] });
    ready = true; frame();
  } else if (data.type === 'play') playing = data.playing;
  else if (data.type === 'pace') pace = data.pace;
  else if (data.type === 'drawn') ready = true;
  else if (data.type === 'check') {
    for (const [id, b] of Object.entries(ROCK_BENCHMARKS)) self.postMessage({ type: 'result', id, ...b.run() });
    self.postMessage({ type: 'capacity', list: [[0.005, 0.4], [0.01, 0.25], [0.01, 0.5], [0.02, 0.4]].map((a) => gravelCapacity(...a)) });
  }
};

(function loop() {
  const now = performance.now(), passed = Math.min(0.1, (now - last) / 1000);
  if (scene && playing && ready) {
    last = now;
    // 見る速さに合わせて進める。計算が間に合わなければ、その分だけゆっくりになる
    const goal = scene.water.time + passed * pace;
    while (scene.water.time < goal && performance.now() < now + 50) scene.rock.step(goal - scene.water.time);
    frame();
  } else if (!playing) last = now;
  setTimeout(loop, scene && playing ? 4 : 30);
})();
