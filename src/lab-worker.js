// lab.html の計算役。山に水を流す役と、理論解と比べる役を、別々の Worker として使う。

import { BENCHMARKS, slopeFlow } from './benchmarks.js';
import { createTerrain, METERS_PER_CELL } from './terrain.js';
import { DRY, GRAVITY, Water } from './water.js';

let water = null, ready = true;

function start({ preset, x, y, rate }) {
  const { n, rock } = createTerrain(preset);
  water = new Water({ nx: n, ny: n, dx: METERS_PER_CELL, bed: rock.map((v) => v * METERS_PER_CELL) });
  water.setSources([{ x, y, rate, radius: 2.5 }]);
  self.postMessage({ type: 'terrain', n, rock: Float32Array.from(rock) });
}

function frame() {
  const { nx: n, h, hu, hv } = water, depth = new Float32Array(n * n), speed = new Float32Array(n * n), speeds = [];
  let rapid = 0, fastest = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = water.at(x, y), d = h[i], k = y * n + x;
      depth[k] = d;
      if (d <= DRY) continue;
      const v = (speed[k] = Math.hypot(hu[i], hv[i]) / d);
      if (d < 0.02) continue; // 薄い水の膜は集計に入れない
      speeds.push(v);
      if (v * v > GRAVITY * d) rapid++;
      if (v > fastest) fastest = v;
    }
  }
  speeds.sort((a, b) => a - b);
  ready = false;
  self.postMessage({
    type: 'frame', depth, speed, time: water.time, fastest,
    typical: speeds[speeds.length >> 1] ?? 0, rapid: speeds.length ? rapid / speeds.length : 0,
    leak: Math.abs(water.volume() + water.volumeOut - water.volumeIn) / (water.volumeIn || 1),
  }, [depth.buffer, speed.buffer]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') start(data);
  else if (data.type === 'source') water?.setSources([{ ...data, radius: 2.5 }]);
  else if (data.type === 'drawn') ready = true;
  else if (data.type === 'check') {
    for (const [id, b] of Object.entries(BENCHMARKS)) self.postMessage({ type: 'result', id, ...b.run() });
    self.postMessage({ type: 'slopes', rows: [0.001, 0.01, 0.05, 0.2].map((slope) => ({ slope, ...slopeFlow(slope, 5) })) });
  }
};

(function loop() {
  if (water && ready) {
    const end = performance.now() + 24;
    do water.step(); while (performance.now() < end);
    frame();
  }
  setTimeout(loop, water ? 0 : 30);
})();
