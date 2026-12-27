// slope-lab.html の計算役。

import { SCENES } from './slope-scenes.js';
import { PUBLISHED, plainSlope, SLOPE_BENCHMARKS, weakest } from './slope-benchmarks.js';

let scene = null, ready = true, playing = true, round = 0;

function frame() {
  const view = scene.view();
  ready = false;
  self.postMessage({ type: 'frame', round, kind: scene.kind, ...view }, [view.height.buffer, ...Object.values(view.layers).map((a) => a.buffer)]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') { scene = new SCENES[data.scene](data); round = data.round; ready = true; frame(); }
  else if (data.type === 'play') playing = data.playing;
  else if (data.type === 'drawn') ready = true;
  else if (data.type === 'check') {
    for (const [id, b] of Object.entries(SLOPE_BENCHMARKS)) self.postMessage({ type: 'result', id, ...b.run() });
    self.postMessage({ type: 'published', got: PUBLISHED.map((p) => weakest(plainSlope(p))) });
  }
};

(function loop() {
  if (scene && playing && ready) {
    const end = performance.now() + 40;
    // 崩れている間は1コマずつ見せる
    do scene.step(); while (performance.now() < end && !scene.moving);
    frame();
  }
  setTimeout(loop, scene && playing ? (scene.moving ? 30 : 0) : 30);
})();
