// 斜面・岸・雨の実験室で使う3つの場面。最初の形、土や岩の強さ、水の量だけを決め、できる形は指定しない。
// どの場面も step() で進み、view() で描画用のデータを返す。

import { Reach, River, strickler } from './bank.js';
import { Hillside } from './landslide.js';
import { concavity, hack, hydraulics, Upland } from './upland.js';

const dice = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
/** なめらかな凹凸。波をいくつか重ねる */
function waves(seed, count = 8) {
  const random = dice(seed), list = Array.from({ length: count }, (_, k) => [random() * 6.3, random() * 6.3, (k + 1) * (0.5 + random()), 1 / (k + 1)]);
  return (x, y) => list.reduce((sum, [turn, start, often, tall]) => sum + tall * Math.sin((x * Math.cos(turn) + y * Math.sin(turn)) * often + start), 0);
}

// ---- 崖と雨 ----

export const HOUR = 3600;
const CLIFF = { n: 80, dx: 1.5, foot: 10, height: 26, rock: 2 };

export class CliffScene {
  /** @param {{cohesion:number, rain:number, river:boolean}} o 粘着力 kPa、雨 mm/時、川が足元を削るか */
  constructor({ cohesion, rain, river, seed = 3 }) {
    const { n, dx, foot, height, rock } = CLIFF, bump = waves(seed);
    Object.assign(this, { rain, river, kind: 'cliff', moving: false, volume: 0, slides: [], last: null, lowest: 9, bank: 74 });
    const ground = Float64Array.from({ length: n * n }, (_, i) => {
      const x = ((i % n) + 0.5) * dx, y = (((i / n) | 0) + 0.5) * dx, edge = 46 + 4 * bump(y / 30, 0.3);
      const t = Math.min(1, Math.max(0, (x - edge) / 13));
      return foot + height * (1 - t) + 0.25 * bump(x / 6, y / 6) + (t === 0 ? 0.04 * (edge - x) : 0);
    });
    this.hill = new Hillside({ nx: n, ny: n, dx, ground, rock: new Float64Array(n * n).fill(rock), earth: { cohesion, friction: 30, weight: 18 }, conductivity: 1e-5, pores: 0.05, table: new Float64Array(n * n).fill(foot - 2), seed });
    for (let y = 0; y < n; y++) this.hill.held.push([y * n + n - 1, foot - 2]); // 右の縁は川の水位
    this.hill.calm(3e-3 / 86400); // ふだんの雨（1日平均3 mm のしみ込み）でできる地下水面から始める
  }

  step() {
    const { hill } = this;
    if (hill.flow) { // 崩れている間は、0.1 秒ずつ見せる
      if (hill.slide(0.1)) this.moving = false;
      return;
    }
    const found = hill.search(500, 60, 30);
    this.lowest = found?.factor ?? 9;
    if (found && found.factor < 1) {
      this.cut(found.sphere);
      const volume = hill.release(found.sphere);
      this.volume += volume;
      this.slides.push({ hour: hill.time / HOUR, volume });
      this.moving = true;
      return;
    }
    hill.seep(HOUR, this.rain / 1000 / HOUR);
    if (this.river) {
      this.bank = Math.max(40, this.bank - 0.06);
      hill.undercut(0.4, (x) => ((x + 0.5) * CLIFF.dx > this.bank ? CLIFF.foot - 1.5 : null));
    }
  }

  /** 最後に崩れた塊の断面を記録する。滑った向きに沿って切る */
  cut([cx, cy, ch, r]) {
    const { hill } = this, { n, dx } = CLIFF, y = Math.min(n - 1, Math.max(0, Math.floor(cy / dx)));
    const line = (a) => Array.from({ length: n }, (_, x) => a[y * n + x]), ground = line(hill.z);
    const slip = ground.map((z, x) => { const s = r * r - ((x + 0.5) * dx - cx) ** 2 - ((y + 0.5) * dx - cy) ** 2, b = s > 0 ? ch - Math.sqrt(s) : Infinity; return b < z ? b : null; });
    this.last = { y, ground, table: line(hill.table), rock: line(hill.rock), slip };
  }

  view() {
    const { hill } = this, { n, dx } = CLIFF, size = n * n;
    const height = Float32Array.from(hill.z), extra = new Float32Array(size), loose = Float32Array.from(hill.debris), safety = Float32Array.from(hill.safety), wet = new Float32Array(size);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        if (hill.flow) extra[i] = hill.flow.h[hill.flow.at(x, y)];
        wet[i] = hill.z[i] - hill.table[i]; // 地下水までの深さ
      }
    }
    let peak = 0;
    for (let i = 0; i < size; i++) peak = Math.max(peak, hill.table[i] - CLIFF.foot + 2);
    return { nx: n, ny: n, dx, height, layers: { extra, loose, safety, wet }, cut: this.last, bank: this.river ? this.bank : null,
      facts: { hours: hill.time / HOUR, lowest: this.lowest, count: this.slides.length, volume: this.volume, water: peak, moving: this.moving, rained: (hill.time / HOUR) * this.rain } };
  }
}

// ---- 川岸 ----

const BANK = { nx: 128, ny: 72, dx: 4, width: 36, grain: 0.03, haste: 300 };
/** 岸の土。tough は草木の根で、岸の砂利が動き出す力が何倍になるか */
export const BANKS = {
  bare: { name: '砂利だけ', cohesion: 0, tough: 1 },
  grass: { name: '草の根', cohesion: 4, tough: 1.4 },
  tree: { name: '木の根', cohesion: 8, tough: 5 },
};

export class BankScene {
  /** @param {{bank:string, slope:number, flow:number, spiral:boolean}} o */
  constructor({ bank, slope, flow, spiral = true, haste = BANK.haste, seed = 7 }) {
    const { nx, ny, dx, width, grain } = BANK, random = dice(seed), manning = strickler(grain), { cohesion, tough } = BANKS[bank];
    this.kind = 'bank';
    this.slope = slope;
    const deep = ((flow * manning) / width / Math.sqrt(slope)) ** 0.6, top = deep * 1.9;
    this.flat = Float64Array.from({ length: nx * ny }, (_, i) => {
      const x = ((i % nx) + 0.5) * dx, y = (((i / nx) | 0) + 0.5 - ny / 2) * dx, line = 6 * Math.sin((4 * Math.PI * x) / (nx * dx));
      return Math.min(top, Math.max(0, (Math.abs(y - line) - width / 2) * 0.6)) + random() * 0.05;
    });
    const water = new Reach({ nx, ny, dx, bed: this.flat.map((v, i) => v + this.fall(i % nx)), manning, slope, flow });
    water.fill((x, y) => Math.max(0, deep - this.flat[y * nx + x]), () => 1.5);
    this.river = new River(water, { grain, haste, bank: { cohesion, tough }, growth: 5 * 86400, spiral });
    this.top = top;
  }

  /** 上流ほど高い分。描くときに引いて、川の形だけを見せる */
  fall(x) { return (BANK.nx - x) * BANK.dx * this.slope; }

  step() { this.river.step(); }

  view() {
    const { river } = this, { nx, ny, dx } = BANK, w = river.water, size = nx * ny;
    const height = new Float32Array(size), depth = new Float32Array(size), firm = new Float32Array(size), pull = new Float32Array(size), change = new Float32Array(size);
    let deepest = 0;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = w.at(x, y), k = y * nx + x;
        height[k] = w.z[i] - this.fall(x); depth[k] = w.h[i] > 0.03 ? w.h[i] : 0; firm[k] = river.firm[i];
        pull[k] = w.h[i] > 0.03 ? river.theta[i] / 0.0495 : 0; change[k] = height[k] - this.flat[k];
        deepest = Math.max(deepest, w.h[i]);
      }
    }
    return { nx, ny, dx, height, layers: { depth, firm, pull, change }, facts: { days: river.age / 86400, width: this.span(), deepest, toppled: river.toppled, streams: this.streams(), haste: river.haste } };
  }

  /** 両岸の間の幅（m）。元の地面より掘れた所を川原とみなす */
  span() {
    const { nx, ny, dx } = BANK, w = this.river.water;
    let n = 0;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (w.z[w.at(x, y)] - this.fall(x) < this.top * 0.75) n++;
    return (n * dx) / nx;
  }

  /** 流れの筋の数。横断面ごとに、平均より5割以上強く流れる所の塊を数えて平均する */
  streams() {
    const { nx, ny, dx } = BANK, w = this.river.water;
    let all = 0;
    for (let x = 0; x < nx; x++) {
      const line = Array.from({ length: ny }, (_, y) => Math.max(0, w.hu[w.at(x, y)]));
      const wet = line.filter((v) => v > 0.05), limit = (1.0 * wet.reduce((a, b) => a + b, 0)) / Math.max(1, wet.length);
      let inside = false;
      for (const v of line) { if (v > limit && !inside) all++; inside = v > limit; }
    }
    return all / nx;
  }
}

// ---- 雨と山 ----

const HILLS = { n: 128, dx: 30 };

/** @param {{runoff:number, uplift:number, layered?:boolean, seed?:number}} o runoff は地面を流れる雨（m/年） */
export function createUpland({ runoff, uplift, seed = 5, n = HILLS.n, dx = HILLS.dx }) {
  const random = dice(seed);
  return new Upland({ nx: n, ny: n, dx, height: Float64Array.from({ length: n * n }, () => random() * 5), ...hydraulics({ runoff }), softSoil: 3, creep: 0.01, steepest: 0.9, weathering: { rate: 3e-4, depth: 0.5 }, uplift });
}

export class MountainScene {
  /** layered: 傾いた硬い層をはさむか */
  constructor({ runoff, uplift, layered = false, pace = 1000, ...rest }) {
    this.kind = 'mountain';
    this.land = createUpland({ runoff, uplift, ...rest });
    this.layered = layered; this.pace = pace; this.lift = 0;
    this.strata();
  }

  /** 隆起とともに上がってくる地層。厚さ 90 m の硬い層が 300 m ごとに、東へ 14 度傾いて重なる */
  hard(i) {
    const { land } = this, deep = land.z[i] - this.lift + (i % land.nx) * land.dx * 0.25;
    return ((deep % 300) + 300) % 300 < 90;
  }
  strata() { if (this.layered) for (let i = 0; i < this.land.z.length; i++) this.land.hardness[i] = this.hard(i) ? 5 : 1; }

  step() {
    this.lift += this.land.uplift * this.pace;
    this.strata();
    this.land.step(this.pace);
  }

  view() {
    const { land } = this, { nx, ny, dx, z, area, slope, soil } = land, { theta, points } = concavity(land, 5e5);
    let highest = 0, sum = 0, bare = 0, dirt = 0;
    for (let i = 0; i < z.length; i++) { highest = Math.max(highest, z[i]); sum += z[i]; dirt += soil[i]; if (soil[i] < 0.05 && !land.fixed[i]) bare++; }
    const layers = { area: Float32Array.from(area), slope: Float32Array.from(slope), soil: Float32Array.from(soil), hard: Float32Array.from(land.hardness), lake: Float32Array.from(slope, (v, i) => (v === 0 && !land.fixed[i] ? 1 : 0)) };
    return { nx, ny, dx, height: Float32Array.from(z), layers, points, theta,
      facts: { years: land.time, highest, mean: sum / z.length, bare: bare / z.length, soil: dirt / z.length, theta, hack: hack(land, 1e5), lifted: land.lifted, gone: land.gone } };
  }
}

export const SCENES = { cliff: CliffScene, bank: BankScene, mountain: MountainScene };
