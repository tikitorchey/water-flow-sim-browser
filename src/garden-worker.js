// garden.html の計算役。暦を目標の速さで進め、描画用のデータを送る。
//
// 速さ（speed）
//   watch: 本物の速さ。水も地形も1秒で1秒（早回しなし）
//   x1: 1シム年を15分で回す。x10, x100 はその10倍、100倍
//   max: 描画を待たずに、できるだけ速く1年の終わりまで回す
// 水が流れていない間は、暦を目標の速さで進めるだけで計算はしない。
// 水が流れている間は、目標の速さに追いつくよう地形の早回し M を上げる（上限は速さごと）。
// 計算が追いつかないときは、暦が目標より遅れる（実際の速さを画面に出す）。

import { Garden, SOIL } from './garden.js';
import { YEAR } from './simtime.js';

const SESSION = 15 * 60; // 1シム年を本物の何秒で回すか
export const SPEEDS = {
  watch: { rate: 1, most: 1 },
  x1: { rate: YEAR / SESSION, most: 60 },
  x10: { rate: (10 * YEAR) / SESSION, most: 200 },
  x100: { rate: (100 * YEAR) / SESSION, most: 1000 },
  max: { rate: Infinity, most: 200 },
};

let garden = null, speed = 'x1', playing = false, ready = true, last = performance.now(), hydro = 2000, shown = { time: 0, real: performance.now() }, pace = 0, ended = false;

function frame() {
  const g = garden, { nx, ny, water: w, sediment: s } = g, size = nx * ny;
  const ground = new Float32Array(size), depth = new Float32Array(size), soil = new Float32Array(size * 3), bare = new Uint8Array(size);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = w.at(x, y), k = y * nx + x, a = s.sample(x, y);
      ground[k] = w.z[i]; depth[k] = w.h[i]; soil.set(a.mix, k * 3); bare[k] = a.thickness < 0.005 ? 1 : 0;
    }
  }
  ready = false;
  self.postMessage({
    type: 'frame', nx, ny, dx: g.dx, ground, depth, soil, bare, time: g.time, morph: g.morph, pace, playing, speed,
    rain: g.weather.rate(g.time), springs: g.springs, water: { ...g.seen, soaked: g.book.soaked + g.book.cleared }, over: g.over,
  }, [ground.buffer, depth.buffer, soil.buffer, bare.buffer]);
}

function finish() {
  ended = true; playing = false;
  const g = garden, history = g.history.map((h) => ({ time: h.time, ground: h.ground }));
  self.postMessage({ type: 'end', summary: g.summary(), start: Float32Array.from(g.start), history, nx: g.nx, ny: g.ny, dx: g.dx });
}

self.onmessage = ({ data }) => {
  if (data.type === 'start') {
    garden = new Garden({ seed: data.seed ?? 1 });
    ended = false; playing = false; ready = true; frame();
    self.postMessage({ type: 'ready', names: SOIL.names, events: garden.weather.events.map((e) => [e.start, e.end, e.total]) });
  } else if (data.type === 'springs') { garden.setSprings(data.springs); if (!playing) { ready = true; frame(); } }
  else if (data.type === 'play') { playing = data.playing && !garden.over; last = performance.now(); shown = { time: garden.time, real: last }; if (!playing) { ready = true; frame(); } }
  else if (data.type === 'speed') { speed = data.speed; last = performance.now(); shown = { time: garden.time, real: last }; }
  else if (data.type === 'drawn') ready = true;
};

(function loop() {
  if (garden && playing && (ready || speed === 'max')) {
    const now = performance.now(), cfg = SPEEDS[speed];
    // 目標の暦（本物の経過時間 × 速さ）。止まっていた間や遅れは持ち越さない
    const elapsed = Math.min(0.25, (now - last) / 1000);
    last = now;
    const target = cfg.rate === Infinity ? YEAR : garden.time + elapsed * cfg.rate;
    const budget = now + (speed === 'max' ? 200 : 30);
    // 地形の早回し: 水が流れているときに目標に追いつく倍率（上限つき）
    garden.setMorph(speed === 'watch' ? 1 : Math.max(1, Math.min(cfg.most, Math.ceil((cfg.rate / hydro) * 1.2))));
    let flowed = 0, t0 = performance.now();
    while (garden.time < target && performance.now() < budget && !garden.over) {
      const before = garden.book.flowing;
      garden.tick(target);
      flowed += garden.book.flowing - before;
    }
    const spent = (performance.now() - t0) / 1000;
    if (flowed > 0 && spent > 0.005) hydro = 0.7 * hydro + 0.3 * (flowed / spent);
    const span = (performance.now() - shown.real) / 1000;
    if (span > 1) { pace = (garden.time - shown.time) / span; shown = { time: garden.time, real: performance.now() }; }
    if (garden.over) { frame(); finish(); }
    else if (ready) frame();
  }
  setTimeout(loop, garden && playing ? 0 : 50);
})();
