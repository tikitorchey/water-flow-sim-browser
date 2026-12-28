// detail-lab.html の計算役。

import { DETAIL_BENCHMARKS } from './detail-benchmarks.js';
import { createPool, createPothole } from './detail-scenes.js';

let scene = null, ready = true, playing = true, track = [];

/** 甌穴は、ほとんど削れなくなったら計算を止める */
const over = () => scene.kind === 'pothole' && scene.finished();

function frame() {
  const { flow, nr, nz, count } = scene, n = nr * nz;
  const speed = new Float32Array(n), up = new Float32Array(n), rock = Float32Array.from(scene.rock), bed = Uint8Array.from(scene.bed);
  for (let k = 0; k < nz; k++) {
    for (let i = 0; i < nr; i++) {
      const c = k * nr + i, f = k * (nr + 1) + i, ur = (flow.u[f] + flow.u[f + 1]) / 2;
      up[c] = (flow.w[c] + flow.w[c + nr]) / 2;
      speed[c] = Math.hypot(ur, up[c], flow.v[c]);
    }
  }
  const shape = scene.shape(), last = track.at(-1);
  // 図の点は、時間か大きさが少し進むたびに残す
  if (!last || scene.age > last[0] * 1.05 + 1 || shape.depth > last[1] + scene.dx) track.push([scene.age, shape.depth, shape.radius, shape.mouth, shape.wide]);
  ready = false;
  self.postMessage({
    type: 'frame', nr, nz, dx: scene.dx, rockRows: scene.rockRows, speed, up, rock, bed, grains: Float32Array.from(scene.pos.subarray(0, count * 3)), size: scene.size,
    age: scene.age, haste: scene.haste, shape, track, done: over(),
  }, [speed.buffer, up.buffer, rock.buffer, bed.buffer]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') { scene = (data.kind === 'pool' ? createPool : createPothole)(data.setup); track = []; ready = true; frame(); }
  else if (data.type === 'play') playing = data.playing;
  else if (data.type === 'drawn') ready = true;
  else if (data.type === 'check') {
    for (const [id, b] of Object.entries(DETAIL_BENCHMARKS)) self.postMessage({ type: 'result', id, ...b.run() });
  }
};

(function loop() {
  if (scene && playing && ready && !over()) {
    const end = performance.now() + 40;
    do scene.step(); while (performance.now() < end && !over());
    frame();
  }
  setTimeout(loop, scene && playing ? 0 : 30);
})();
