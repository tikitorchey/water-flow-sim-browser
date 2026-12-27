// シミュレーションの進行、履歴（巻き戻し）、描画用データの作成。Worker の中でも外でも動く。

import { createTerrain, plantTrees } from './terrain.js';
import { Simulation } from './sim.js';
import { detectLandforms } from './landforms.js';

const MAX_SNAPSHOTS = 40;
const FIRST_INTERVAL = 200;
/** 地形を見分ける間隔（ステップ） */
const DETECT_EVERY = 200;
/** 描画と同じ向きの光（x, 高さ, y）。影の計算に使う */
export const LIGHT = [-0.62, 0.62, -0.48];

export class Engine {
  constructor(send) {
    this.send = send; // (message, transferList) => void
    this.rate = 60; // 1秒あたりのステップ数
    this.playing = false;
    this.buffers = [];
    this.debt = 0;
    this.last = 0;
    this.dirty = true;
  }

  handle(m) {
    if (m.type === 'init') this.init(m.preset, m.sources);
    else if (m.type === 'buffers') this.buffers.push(m);
    else if (!this.sim) return;
    else if (m.type === 'sources') this.sim.setSources(m.sources);
    else if (m.type === 'rate') this.rate = m.rate;
    else if (m.type === 'play') this.play(m.playing);
    else if (m.type === 'seek') this.seek(m.index);
  }

  init(preset, sources = []) {
    const terrain = createTerrain(preset);
    this.sim = new Simulation(terrain);
    this.sim.setSources(sources);
    this.history = [];
    this.found = new Set();
    this.interval = FIRST_INTERVAL;
    this.viewing = null;
    this.playing = false;
    this.debt = 0;
    this.capture();
    const size = terrain.n * terrain.n * 4;
    this.buffers = [0, 1].map(() => ({ a: new Float32Array(size), b: new Float32Array(size) }));
    this.dirty = true;
    this.send({ type: 'terrain', n: terrain.n, offset: terrain.offset, rockIds: terrain.rockIds, trees: plantTrees(terrain) });
  }

  capture() {
    const s = this.sim;
    if (this.history.length && this.history[this.history.length - 1].steps === s.steps) return;
    this.history.push({
      steps: s.steps,
      rock: Float32Array.from(s.rock),
      loose: Float32Array.from(s.loose),
      water: Float32Array.from(s.water),
      load: Float32Array.from(s.load),
      flow: Float32Array.from(s.flow),
      sedimentOut: s.sedimentOut,
    });
    if (this.history.length > MAX_SNAPSHOTS) {
      // 古い記録を1つおきに間引き、間隔を倍にする。最初と最新は残す
      const newest = this.history.length - 1;
      this.history = this.history.filter((_, i) => i % 2 === 0 || i === newest);
      this.interval *= 2;
    }
  }

  /** この山で初めて見つかった地形を知らせる */
  detect() {
    for (const landform of detectLandforms(this.sim)) {
      if (this.found.has(landform.id)) continue;
      this.found.add(landform.id);
      this.send({ type: 'found', ...landform, steps: this.sim.steps });
    }
  }

  play(playing) {
    if (playing && this.viewing !== null) {
      // 巻き戻した時点から、新しい歴史を始める
      const h = this.history[this.viewing], s = this.sim;
      for (const key of ['rock', 'loose', 'water', 'load', 'flow']) s[key].set(h[key]);
      s.flux.fill(0);
      s.tileActive.fill(1);
      s.steps = h.steps;
      s.sedimentOut = h.sedimentOut;
      this.history.length = this.viewing + 1;
      this.viewing = null;
    }
    if (playing && !this.playing) { this.last = 0; this.debt = 0; }
    this.playing = playing;
    this.dirty = true;
  }

  seek(index) {
    this.playing = false;
    if (this.viewing === null) this.capture();
    this.viewing = Math.max(0, Math.min(this.history.length - 1, index));
    this.dirty = true;
  }

  /** 1回ぶん進める。now はミリ秒 */
  tick(now, clock) {
    if (!this.sim) return;
    if (this.playing) {
      const elapsed = this.last ? Math.min(100, now - this.last) : 16;
      this.last = now;
      // 計算が追いつかないぶんは溜めずに捨てる
      this.debt = Math.min(this.debt + (elapsed * this.rate) / 1000, this.rate * 0.1 + 1);
      const end = clock() + 28;
      while (this.debt >= 1) {
        this.sim.step();
        this.debt--;
        this.dirty = true;
        if (this.sim.steps % this.interval === 0) this.capture();
        if (this.sim.steps % DETECT_EVERY === 0) this.detect();
        if (clock() > end) break;
      }
    }
    if (this.dirty && this.buffers.length) this.frame();
  }

  frame() {
    const { sim, history } = this;
    const view = this.viewing === null ? sim : history[this.viewing];
    const { a, b } = this.buffers.pop();
    fillFrame(sim, view, a, b);
    let deepest = 0;
    for (let i = 3; i < b.length; i += 4) if (b[i] > deepest) deepest = b[i];
    this.dirty = false;
    this.send({
      type: 'frame', a, b, deepest,
      steps: view.steps,
      count: history.length,
      index: this.viewing === null ? history.length - 1 : this.viewing,
      playing: this.playing,
    }, [a.buffer, b.buffer]);
  }
}

/**
 * a: 地面の高さ, 水深, 堆積物の厚さ, 流量
 * b: 日当たり(0-1), くぼみの暗さ(0-1), 濁り, 元の地面から削れた深さ
 */
function fillFrame(sim, view, a, b) {
  const n = sim.n, size = n * n;
  for (let i = 0; i < size; i++) {
    const o = i * 4, w = view.water[i], ground = view.rock[i] + view.loose[i];
    a[o] = ground;
    a[o + 1] = w;
    a[o + 2] = view.loose[i];
    a[o + 3] = view.flow[i];
    b[o + 2] = w > 1e-3 ? Math.min(1, view.load[i] / (w * 4 + 0.5)) : 0;
    b[o + 3] = sim.initial[i] - ground;
  }
  // 光の来る側から順にたどり、影の高さを伝える
  const sx = LIGHT[0] < 0 ? -1 : 1, sy = LIGHT[2] < 0 ? -1 : 1;
  const side = Math.abs(LIGHT[2] / LIGHT[0]); // x に1進む間の y の移動
  const fall = Math.hypot(1, side) * (LIGHT[1] / Math.hypot(LIGHT[0], LIGHT[2]));
  const shade = (fillFrame.shade ||= new Float32Array(size));
  for (let e = 0; e < n; e++) {
    const x = sx < 0 ? e : n - 1 - e;
    for (let y = 0; y < n; y++) {
      const i = y * n + x, h = a[i * 4], px = x + sx, py = y + sy;
      let s = -1e3;
      if (px >= 0 && px < n && py >= 0 && py < n) {
        s = shade[y * n + px] * (1 - side) + shade[py * n + px] * side - fall;
      }
      b[i * 4] = Math.min(1, Math.max(0, 1 - (s - h) * 0.8));
      shade[i] = Math.max(s, h);
    }
  }
  // 周りより低い所を暗くする（二重の移動平均との差）
  const blur = (fillFrame.blur ||= new Float32Array(size)), tmp = (fillFrame.tmp ||= new Float32Array(size));
  const radius = 5;
  boxBlur((i) => a[i * 4], tmp, n, 1, n, radius);
  boxBlur((i) => tmp[i], blur, n, n, 1, radius);
  for (let i = 0; i < size; i++) {
    b[i * 4 + 1] = Math.min(1.15, Math.max(0.35, 1 - (blur[i] - a[i * 4]) * 0.1));
  }
}

function boxBlur(read, out, n, step, stride, r) {
  for (let l = 0; l < n; l++) {
    const base = l * stride;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += read(base + Math.max(0, k) * step);
    for (let k = 0; k < n; k++) {
      out[base + k * step] = sum / (2 * r + 1);
      sum += read(base + Math.min(n - 1, k + r + 1) * step) - read(base + Math.max(0, k - r) * step);
    }
  }
}
