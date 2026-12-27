// sediment-lab.html の計算役。

import { SEDIMENT_BENCHMARKS } from './sediment-benchmarks.js';
import { createScene } from './sediment-scenes.js';

let scene = null, ready = true, playing = true;

function frame() {
  const { water: w, sediment: s, n } = scene, size = n * n;
  const depth = new Float32Array(size), thick = new Float32Array(size), ground = new Float32Array(size), mix = new Float32Array(size * 3);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = w.at(x, y), k = y * n + x, a = s.sample(x, y);
      depth[k] = w.h[i]; ground[k] = w.z[i]; thick[k] = a.thickness;
      mix.set(a.mix, k * 3);
    }
  }
  ready = false;
  self.postMessage({ type: 'frame', n, depth, thick, ground, mix, age: s.age, ledger: s.ledger() }, [depth.buffer, thick.buffer, ground.buffer, mix.buffer]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') { scene = createScene(data.scene, data); ready = true; frame(); }
  else if (data.type === 'play') playing = data.playing;
  else if (data.type === 'drawn') ready = true;
  else if (data.type === 'check') {
    for (const [id, b] of Object.entries(SEDIMENT_BENCHMARKS)) self.postMessage({ type: 'result', id, ...b.run() });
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
