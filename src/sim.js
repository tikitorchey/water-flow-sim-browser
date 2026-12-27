// 水と土砂の計算。描画やブラウザの機能には依存しない（Node のテストからも使う）。
//
// 1ステップの流れ:
//   水源 → 水の移動（仮想パイプ法・8方向） → 土砂の運搬 → 削る／積もる → 岸を削る → 斜面の崩れ
// 土砂は体積で数え、岩盤 rock・堆積物 loose・水中の土砂 load・域外へ出た量 の合計が保たれる。

import { TABLE_MIN, TABLE_SIZE, TABLE_STEP } from './terrain.js';

/** 1ステップを何年とみなすか。見やすさのための目安で、実測に合わせた値ではない */
export const YEARS_PER_STEP = 40;

export const PARAMS = {
  gravity: 0.16, // 水面の落差が流量を加速する強さ
  damping: 0.88, // 流量に掛ける摩擦
  loss: 2e-5, // 蒸発・浸透（1マス1ステップ）
  capacity: 14, // 運べる土砂量 = capacity × 流れの仕事率。地形変化を早回しする倍率を含む
  entrain: 0.12, // 堆積物を巻き上げる速さ
  incise: 0.03, // 岩盤を削る速さ（岩の erod を掛ける）
  settle: 0.06, // 運びきれない土砂が積もる速さ
  bank: 0.05, // 岸を横に削る速さ
  threshold: 0.0008, // これより弱い流れは岩盤を削らない
  maxDrop: 2.5, // 滝の1マスで数える落差の上限
  looseTan: 0.6, // 堆積物の安息角（約31度）
  slideEvery: 4, // 斜面の崩れを計算する間隔
};

const DX = [1, -1, 0, 0, 1, -1, 1, -1];
const DY = [0, 0, 1, -1, 1, -1, -1, 1];
const DIAG = Math.SQRT1_2;
const TILE = 16;
/** 動きが止まってから、そのタイルの崩れの計算をやめるまでの回数 */
const TILE_REST = 6;

export class Simulation {
  constructor(terrain, params = {}) {
    this.p = { ...PARAMS, ...params };
    this.terrain = terrain;
    const n = (this.n = terrain.n), size = n * n;
    this.rock = Float64Array.from(terrain.rock);
    this.initial = Float64Array.from(terrain.rock);
    this.loose = new Float64Array(size);
    this.water = new Float64Array(size);
    this.load = new Float64Array(size);
    this.power = new Float32Array(size);
    this.flow = new Float32Array(size);
    this.flux = new Float32Array(size * 8);
    this.dWater = new Float64Array(size);
    this.dLoad = new Float64Array(size);
    this.wet = new Int32Array(size);
    this.sources = [];
    this.steps = 0;
    this.waterIn = this.waterOut = this.sedimentOut = 0;
    this.offs = DX.map((dx, d) => DY[d] * n + dx);
    this.tiles = Math.ceil(n / TILE);
    this.tileActive = new Uint8Array(this.tiles * this.tiles);
    this.random = 1;
    // もとからある斜面は長い時間を経て安定しているとみなし、水が触れるまで崩さない
    this.hold = new Float32Array(size);
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        const i = y * n + x;
        for (const o of this.offs) this.hold[i] = Math.max(this.hold[i], 1.08 * (this.rock[i] - this.rock[i + o]));
      }
    }
  }

  /** (x, y) の周りを、斜面の崩れを計算する範囲に入れる */
  wake(x, y) {
    const t = this.tiles;
    const x0 = Math.max(0, (x - 1) >> 4), x1 = Math.min(t - 1, (x + 1) >> 4);
    const y0 = Math.max(0, (y - 1) >> 4), y1 = Math.min(t - 1, (y + 1) >> 4);
    for (let b = y0; b <= y1; b++) for (let a = x0; a <= x1; a++) this.tileActive[b * t + a] = TILE_REST;
  }

  /** sources: [{x, y, rate}] マス座標と1ステップの水量 */
  setSources(sources) {
    this.sources = sources.map((s) => {
      const cells = [];
      let total = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const x = Math.round(s.x) + dx, y = Math.round(s.y) + dy;
          const w = Math.max(0, 1 - Math.hypot(dx, dy) / 2.5);
          if (w > 0 && x > 0 && y > 0 && x < this.n - 1 && y < this.n - 1) {
            cells.push([y * this.n + x, w]);
            total += w;
          }
        }
      }
      return { rate: s.rate, cells: cells.map(([i, w]) => [i, w / total]) };
    });
  }

  layer(i, z) {
    const t = ((z + this.terrain.offset[i] - TABLE_MIN) / TABLE_STEP) | 0;
    return t < 0 ? 0 : t >= TABLE_SIZE ? TABLE_SIZE - 1 : t;
  }

  step(count = 1) {
    for (let k = 0; k < count; k++) {
      this.addSources();
      this.moveWater();
      this.erode();
      if (this.steps % this.p.slideEvery === 0) this.slide((this.steps / this.p.slideEvery) & 1);
      this.steps++;
    }
  }

  addSources() {
    for (const s of this.sources) {
      for (const [i, w] of s.cells) {
        this.water[i] += s.rate * w;
        this.waterIn += s.rate * w;
      }
    }
  }

  moveWater() {
    const { n, rock, loose, water, load, flux, dWater, dLoad, wet, power, flow, offs, p } = this;
    const size = n * n, last = n - 1;
    let count = 0;
    for (let i = 0; i < size; i++) {
      power[i] = 0;
      flow[i] *= 0.95;
      const w = water[i];
      if (w <= 0) continue;
      if (w < 1e-4) {
        // 薄く残った水は消し、含んでいた土砂を置く
        this.waterOut += w;
        water[i] = 0;
        loose[i] += load[i];
        load[i] = 0;
        flux.fill(0, i * 8, i * 8 + 8);
        continue;
      }
      wet[count++] = i;
    }
    this.wetCount = count;
    for (let c = 0; c < count; c++) {
      const i = wet[c], x = i % n, y = (i / n) | 0, b = i * 8;
      if (x === 0 || y === 0 || x === last || y === last) {
        // 縁の外へ流れ出る
        const f = 0.5, v = water[i] * f, s = load[i] * f;
        dWater[i] -= v; dLoad[i] -= s;
        this.waterOut += v; this.sedimentOut += s;
        // 縁から内側へは流れを戻さない
        continue;
      }
      const w = water[i], h = rock[i] + loose[i] + w;
      let sum = 0;
      for (let d = 0; d < 8; d++) {
        const j = i + offs[d];
        const drop = h - rock[j] - loose[j] - water[j];
        const width = d < 4 ? 1 : 0.5;
        let f = flux[b + d] * p.damping + p.gravity * width * drop * (d < 4 ? 1 : DIAG);
        if (f < 0) f = 0;
        flux[b + d] = f;
        sum += f;
      }
      if (sum <= 0) continue;
      const scale = sum > w ? w / sum : 1;
      const carry = load[i] / w;
      let work = 0, moved = 0;
      for (let d = 0; d < 8; d++) {
        let v = flux[b + d];
        if (v === 0) continue;
        v *= scale;
        flux[b + d] = v;
        const j = i + offs[d];
        const drop = (h - rock[j] - loose[j] - water[j]) * (d < 4 ? 1 : DIAG);
        if (drop > 0) work += v * Math.min(drop, p.maxDrop);
        moved += v;
        dWater[j] += v; dLoad[j] += carry * v;
      }
      dWater[i] -= moved; dLoad[i] -= carry * moved;
      power[i] = work;
      flow[i] += moved * 0.05;
    }
    for (let i = 0; i < size; i++) {
      if (dWater[i] !== 0 || dLoad[i] !== 0) {
        water[i] = Math.max(0, water[i] + dWater[i]);
        load[i] = Math.max(0, load[i] + dLoad[i]);
        dWater[i] = dLoad[i] = 0;
      }
    }
  }

  erode() {
    const { n, rock, loose, water, load, wet, power, offs, p } = this;
    const { erod, vary } = this.terrain, last = n - 1;
    for (let c = 0; c < this.wetCount; c++) {
      const i = wet[c], x = i % n, y = (i / n) | 0;
      const loss = Math.min(water[i], p.loss);
      water[i] -= loss;
      this.waterOut += loss;
      if (x === 0 || y === 0 || x === last || y === last) continue;
      if (power[i] > p.threshold) this.wake(x, y);
      const work = power[i], cap = p.capacity * work, carried = load[i];
      if (carried > cap) {
        const v = p.settle * (carried - cap);
        load[i] -= v;
        loose[i] += v;
        continue;
      }
      // 下流の地面より深くは掘らない（穴だらけになるのを防ぐ）
      const ground = rock[i] + loose[i];
      let low = ground;
      for (let d = 0; d < 8; d++) {
        const j = i + offs[d], g = rock[j] + loose[j];
        if (g < low) low = g;
      }
      const room = 0.2 * (ground - low);
      const want = cap - carried;
      const lift = Math.min(loose[i], p.entrain * want, room);
      loose[i] -= lift;
      load[i] += lift;
      if (work < p.threshold) continue;
      if (loose[i] < 0.05) {
        const cut = Math.min(p.incise * vary[i] * erod[this.layer(i, rock[i])] * want, room - lift);
        if (cut > 0) {
          rock[i] -= cut;
          load[i] += cut;
        }
      }
      // 岸の足元を削る
      const surface = rock[i] + loose[i] + water[i];
      for (let d = 0; d < 4; d++) {
        const j = i + offs[d], jx = j % n, jy = (j / n) | 0;
        if (jx === 0 || jy === 0 || jx === last || jy === last) continue;
        const above = rock[j] + loose[j] - surface;
        if (above <= 0) continue;
        const fromLoose = Math.min(loose[j], p.bank * want * 0.5, above * 0.1);
        loose[j] -= fromLoose;
        load[i] += fromLoose;
        if (loose[j] > 0.05) continue;
        // 水面の高さにある層の硬さで決まる
        const cut = Math.min(p.bank * p.incise * vary[j] * erod[this.layer(j, surface)] * want * 4, above * 0.1);
        rock[j] -= cut;
        load[i] += cut;
      }
    }
  }

  /**
   * 急すぎる斜面を崩す。岩は崩れると下のマスの堆積物になる。
   * 動きのあるタイルだけを計算する。back は走査の向きで、交互に変えて偏りを消す。
   */
  slide(back) {
    const t = this.tiles, last = this.n - 2;
    for (let a = 0; a < t * t; a++) {
      const k = back ? t * t - 1 - a : a;
      if (this.tileActive[k] === 0) continue;
      this.tileActive[k]--;
      const x0 = (k % t) * TILE, y0 = ((k / t) | 0) * TILE;
      this.slideTile(Math.max(1, x0), Math.max(1, y0), Math.min(last, x0 + TILE - 1), Math.min(last, y0 + TILE - 1), back);
    }
  }

  slideTile(x0, y0, x1, y1, back) {
    const { n, rock, loose, offs, hold, p } = this;
    const { tan, vary } = this.terrain;
    for (let a = y0; a <= y1; a++) {
      const y = back ? y1 + y0 - a : a;
      for (let e = x0; e <= x1; e++) {
        const x = back ? x1 + x0 - e : e, i = y * n + x;
        const ground = rock[i] + loose[i];
        let best = 0, pick = 0, to = -1, dist = 1;
        for (let d = 0; d < 8; d++) {
          const j = i + offs[d];
          const slope = (ground - rock[j] - loose[j]) * (d < 4 ? 1 : DIAG);
          if (slope <= p.looseTan) continue;
          // 落ちる向きを少し散らし、崖錐に格子の筋が出るのを防ぐ
          this.random = (Math.imul(this.random, 1664525) + 1013904223) | 0;
          const score = slope * (1 + (this.random >>> 16) * 7e-6);
          if (score > pick) { pick = score; best = slope; to = j; dist = d < 4 ? 1 : Math.SQRT2; }
        }
        if (to < 0) continue;
        let moved = 0;
        if (loose[i] > 0) {
          const v = Math.min(loose[i], 0.3 * (best - p.looseTan) * dist);
          loose[i] -= v;
          loose[to] += v;
          moved = v;
        }
        if (loose[i] <= 0) {
          const face = rock[i] - rock[to] - loose[to];
          // 崖の面の中ほどにある層の強さで、立っていられる高さが決まる
          const limit = Math.max(hold[i], (tan[this.layer(i, rock[i] - face * 0.5)] * dist) / Math.sqrt(vary[i]));
          if (face > limit) {
            const v = 0.12 * (face - limit);
            rock[i] -= v;
            loose[to] += v;
            moved += v;
          }
        }
        if (moved > 0.002) this.wake(x, y);
      }
    }
  }

  totals() {
    let water = 0, solid = 0;
    for (let i = 0; i < this.rock.length; i++) {
      water += this.water[i];
      solid += this.rock[i] + this.loose[i] + this.load[i];
    }
    return { water: water + this.waterOut - this.waterIn, solid: solid + this.sedimentOut };
  }

  stats() {
    let deepest = 0, removed = 0;
    for (let i = 0; i < this.rock.length; i++) {
      const cut = this.initial[i] - this.rock[i] - this.loose[i];
      if (cut > deepest) deepest = cut;
      if (cut > 0) removed += cut;
    }
    return { deepest, removed, sedimentOut: this.sedimentOut };
  }
}
