// range-lab.html の計算役。

import { createRange } from './range-scenes.js';

const YEARS = { slow: 100, fast: 500 }; // 1回の計算で進める年数
let land = null, ready = true, playing = true, round = 0, pace = 'slow', sea = 'still', since = 0, settings = {};

/** 海面の高さ（m）。動かし始めた時刻 since からの年数で決まる。2万年で下がり、1万年で戻る（氷期の終わりを縮めた形） */
const SEA = {
  still: () => 0,
  cycle: (t) => (t < 20000 ? -80 * (t / 20000) : t < 30000 ? -80 * (1 - (t - 20000) / 10000) : 0),
  low: (t) => -80 * Math.min(1, t / 20000),
};

function start(data) {
  settings = data;
  land = createRange({ uplift: data.uplift, seed: data.seed ?? 7 });
  sea = 'still'; since = 0; round = data.round; ready = true;
  land.base = (t) => SEA[sea](t - since);
  frame();
}

function frame() {
  const r = land, size = r.z.length;
  r.route();
  let high = -Infinity, mean = 0, thick = 0, lake = 0;
  const hard = new Float32Array(size), water = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    if (r.fixed[i]) continue;
    high = Math.max(high, r.z[i]); mean += r.z[i];
    if (r.soil[i] > 2) thick++;
    hard[i] = r.hardness[i];
    if (r.filled[i] > r.z[i] + 0.05) { water[i] = r.filled[i] - r.z[i]; lake++; }
  }
  const inner = size - r.nx;
  const view = {
    nx: r.nx, ny: r.ny, dx: r.dx, height: Float32Array.from(r.z),
    layers: { soil: Float32Array.from(r.soil), area: Float32Array.from(r.area), hard, water, flux: Float32Array.from(r.flux) },
    facts: { years: r.time, high, mean: mean / inner, thick: thick / inner, lake, sea: r.fixed.findIndex((v) => v) >= 0 ? r.z[r.fixed.findIndex((v) => v)] : 0, out: r.gone - (r.lastGone ?? 0), lifted: r.lifted, gone: r.gone, seaMode: sea },
  };
  ready = false;
  self.postMessage({ type: 'frame', round, ...view }, [view.height.buffer, ...Object.values(view.layers).map((a) => a.buffer)]);
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') start(data);
  else if (data.type === 'play') playing = data.playing;
  else if (data.type === 'pace') pace = data.pace;
  else if (data.type === 'sea') { sea = data.sea; since = land.time; }
  else if (data.type === 'drawn') ready = true;
};

(function loop() {
  if (land && playing && ready) {
    const end = performance.now() + 60;
    do land.step(YEARS[pace]); while (performance.now() < end);
    frame();
  }
  setTimeout(loop, land && playing ? 0 : 30);
})();
