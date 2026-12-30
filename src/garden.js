// お庭。6 m × 4 m の庭を10 cmのマスで解き、1シム年のあいだ水源と雨が地面をどう変えるかを見る。
//
// 使う計算と、足した仕組み
//   水: water.js（浅水方程式、マニング則と水の粘り気）。数mmの水膜では粘り気が効く。
//   土砂: sediment.js（転がる・浮く・沈む、崩れ）。7 cmのマスの扇状地の水槽実験で確かめた計算で、庭の大きさに近い。
//   岩: 石は削れない岩盤として置くだけ（1年では岩はほとんど削れない）。
//   雨: weather.js の1年の雨を、すべてのマスに降らせる。
//   しみ込みと蒸発: 土のあるマスでは、水が一定の速さ（飽和透水係数）で地面にしみ込む。水のあるマスは蒸発もする。
//                   しみ込みを上回る雨だけが流れになる（ホートン型の表面流）。
//
// 時計
//   暦（time）は1シム年目の1月1日0時からの秒。水が流れていない間（雨がなく、水源もなく、地面の水が引いた後）は、
//   地形も変わらないので、次の雨まで計算を飛ばす。
//   水が流れている間は、水の1秒を地形の M 秒として進める（morph、地形の早回し。Delft3D などの MORFAC と同じ考え方）。
//   雨の強さも水源の量も本物のまま流し、暦は水の時間 × M だけ進む。水の量は 1/M に縮むが、地形の変わり方は M 倍になる。
//   M = 1 なら、水も地形も本物の速さで動く。

import { Sediment } from './sediment.js';
import { DAY, YEAR } from './simtime.js';
import { Water } from './water.js';
import { TOKYO, Weather } from './weather.js';

/** 庭の土。泥・砂・砂利（直径 m）と割合 */
export const SOIL = { grains: [{ size: 5e-5 }, { size: 5e-4 }, { size: 5e-3 }], mix: [0.1, 0.65, 0.25], names: ['泥', '砂', '砂利'] };

/**
 * 雨で流れている間の、地形の早回しの上限。雨の水は早回しで 1/M に縮むので、M が大きいと、
 * しみ込みを超えた水が集まって流れになる前に雨が終わってしまう（tools/garden-year.mjs で M を変えて確かめた値）
 */
export const RAIN_MOST = 10;

/** 1時間に mm → m/s */
const mmPerHour = (v) => v / 1000 / 3600;

/** 用意した庭の形。奥（y が小さい側）が高く、手前の縁から水が出ていく。築山、くぼみ、石が2つ */
export function layout({ nx, ny, dx }) {
  const length = ny * dx, bump = (x, y, cx, cy, r) => Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * r * r));
  const stones = [[2.6, 2.5, 0.22], [4.9, 0.95, 0.28], [1.05, 3.1, 0.16]];
  const ground = new Float64Array(nx * ny), rock = new Float64Array(nx * ny);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const px = (x + 0.5) * dx, py = (y + 0.5) * dx, i = y * nx + x;
      const surface = 0.3 + 0.04 * (length - py) + 0.45 * bump(px, py, 1.4, 1.0, 0.6) - 0.16 * bump(px, py, 4.2, 2.0, 0.45);
      let stone = 0.05;
      for (const [cx, cy, r] of stones) {
        const d = Math.hypot(px - cx, py - cy);
        if (d < r) stone = Math.max(stone, surface + 0.18 * Math.sqrt(1 - (d / r) ** 2));
      }
      rock[i] = stone; ground[i] = Math.max(stone, surface);
    }
  }
  return { ground, rock };
}

export class Garden {
  /**
   * @param {object} [o]
   * @param {number} [o.width] 横（m）
   * @param {number} [o.length] 奥行き（m）
   * @param {number} [o.dx] マスの大きさ（m）
   * @param {number} [o.seed] 1年の天気を決める種
   * @param {object} [o.climate] 月の雨（weather.js の TOKYO と同じ形）
   * @param {number} [o.infiltration] 飽和透水係数（mm/時）。締まった砂まじりの土で10 mm/時ほど
   * @param {number} [o.evaporation] 水面からの蒸発（mm/日）
   */
  constructor({ width = 6, length = 4, dx = 0.1, seed = 1, climate = TOKYO, infiltration = 10, evaporation = 3, rainMost = RAIN_MOST } = {}) {
    const nx = Math.round(width / dx), ny = Math.round(length / dx);
    Object.assign(this, { nx, ny, dx, seed });
    const { ground, rock } = layout({ nx, ny, dx });
    const wall = { type: 'wall' };
    this.water = new Water({ nx, ny, dx, bed: ground, manning: 0.02, edges: { north: wall, east: wall, west: wall, south: { type: 'open' } } });
    this.sediment = new Sediment(this.water, { grains: SOIL.grains, rock, mixing: 0.01, haste: 1 });
    this.sediment.cover((x, y) => ground[y * nx + x] - rock[y * nx + x], SOIL.mix);
    this.weather = Weather.year(climate, seed);
    this.soak = mmPerHour(infiltration);
    this.dry = evaporation / 1000 / DAY;
    this.morph = 1; // 今の地形の早回し
    this.want = 1; // 求められた早回し（request）
    this.rainMost = rainMost; // 雨で流れている間の早回しの上限
    this.time = 0;
    this.springs = [];
    this.spring = new Float64Array(this.water.size); // 水源から入る速さ（m/s、マスごと）
    this.raining = -1;
    this.start = this.ground();
    // 水の収支（m³）。book は水の計算が実際に流した量、seen は早回しを掛けて暦に直した量（雨なら、暦のあいだに降った量）
    this.book = { rain: 0, spring: 0, soaked: 0, evaporated: 0, cleared: 0, out: 0, flowing: 0 };
    this.seen = { rain: 0, spring: 0, out: 0 };
    this.history = [{ time: 0, ground: Float32Array.from(this.start) }];
  }

  /** 地面の高さ（m）。長さ nx*ny */
  ground() {
    const { nx, ny, water: w } = this, out = new Float64Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) out[y * nx + x] = w.z[w.at(x, y)];
    return out;
  }

  /** 水源を決める。list: [{x, y, rate}] x, y はマスの番号、rate は m³/秒 */
  setSprings(list) {
    this.springs = list.map((s) => ({ ...s }));
    const w = this.water, keep = Float64Array.from(w.rain);
    w.setSources(this.springs);
    this.spring.set(w.rain);
    w.rain.set(keep);
    this.raining = -1; // 次の計算で雨と足し直す
  }

  /** 地形の早回し M を変える。水の中にある土砂は「量 × 早回し」で数えているので、量を保つよう掛け直す */
  setMorph(m) {
    const s = this.sediment, old = s.haste;
    if (m === old) return;
    for (const load of s.load) for (let i = 0; i < load.length; i++) load[i] *= old / m;
    s.haste = this.morph = m;
  }

  /** 早回しを求める。雨が降っている間と、水源がなく雨水だけが流れている間は rainMost で止める */
  request(m) { this.want = m; }

  /** 今の流れに使う早回し */
  allowed() {
    const rainy = this.springs.length === 0 || this.weather.at(this.time) !== null;
    return Math.max(1, rainy ? Math.min(this.want, this.rainMost) : this.want);
  }

  /** 地面の上にある水の量（m³） */
  surface() {
    const { water: w } = this;
    let v = 0;
    for (let y = 0; y < w.ny; y++) for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) v += w.h[i];
    return v * w.dx * w.dx;
  }

  /** 地面の水のいちばん速い流れ（m/s） */
  fastest() {
    const { water: w } = this;
    let top = 0;
    for (let y = 0; y < w.ny; y++) {
      for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) {
        const h = w.h[i];
        if (h > 1e-4) top = Math.max(top, Math.hypot(w.hu[i], w.hv[i]) / h);
      }
    }
    return top;
  }

  /**
   * 計算が要るか。雨か水源があるか、地面の水がまだ流れている（1 cm/秒より速い）なら要る。
   * 止まった水たまりは土を動かさないので、しみ込みと蒸発だけを、飛ばす時間ぶんまとめて引く。
   */
  busy() {
    return this.springs.length > 0 || this.weather.at(this.time) !== null || this.fastest() > 0.01;
  }

  /** 1年が終わったか */
  get over() { return this.time >= YEAR - 1e-6; }

  /** 雨と水源を、水の計算の「入る水」にまとめる */
  feed(rate) {
    if (rate === this.raining) return;
    const { water: w, spring } = this;
    for (let y = 0; y < w.ny; y++) for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) w.rain[i] = spring[i] + rate;
    this.raining = rate;
  }

  /** しみ込みと蒸発で、dt 秒のあいだに地面の水を減らす */
  drain(dt) {
    const { water: w, sediment: s, soak, dry, book } = this, area = w.dx * w.dx;
    for (let y = 0; y < w.ny; y++) {
      for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) {
        const h = w.h[i];
        if (h <= 0) continue;
        const ground = s.loose(i) > 0.005 ? soak : 0; // 石の上はしみ込まない
        const take = Math.min(h, (ground + dry) * dt), f = (h - take) / h;
        book.soaked += (take * ground) / (ground + dry) * area;
        book.evaporated += (take * dry) / (ground + dry) * area;
        w.h[i] = h - take; w.hu[i] *= f; w.hv[i] *= f;
      }
    }
  }

  /** 乾いた日に入る前に、残ったわずかな水を地面に返す（しみ込んだものとして数える） */
  clear() {
    const { water: w } = this, area = w.dx * w.dx;
    for (let y = 0; y < w.ny; y++) {
      for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) {
        this.book.cleared += w.h[i] * area;
        w.h[i] = w.hu[i] = w.hv[i] = 0;
      }
    }
  }

  /**
   * 暦を until まで（1年の終わりを越えない範囲で）、1回ぶん進める。
   * @returns {number} 進んだ暦の秒
   */
  tick(until = YEAR) {
    const t = this.time, end = Math.min(until, YEAR);
    if (t >= end) return 0;
    if (!this.busy()) {
      const next = Math.min(end, this.weather.next(t));
      this.drain(next - t);
      if (this.surface() < 1e-6) this.clear();
      this.time = next;
      this.record();
      return next - t;
    }
    // 早回しは、土砂をまとめて動かした直後（水の時間がたまっていない時）だけ変える
    if (this.sediment.pending === 0) this.setMorph(this.allowed());
    const m = this.morph, w = this.water, rate = this.weather.rate(t);
    this.feed(rate);
    // 雨の強さの曲がり目をまたがない。強さは刻みの間一定とみなす
    const edge = Math.min(end, this.weather.boundary(t));
    const before = w.volumeIn, gone = w.volumeOut;
    const dt = this.sediment.step(Math.max(1e-6, (edge - t) / m));
    const total = w.volumeIn - before, rained = Math.min(total, rate * this.nx * this.ny * this.dx * this.dx * dt), out = w.volumeOut - gone;
    this.book.rain += rained; this.book.spring += total - rained; this.book.out += out;
    this.seen.rain += rained * m; this.seen.spring += (total - rained) * m; this.seen.out += out * m;
    this.drain(dt);
    this.book.flowing += dt;
    this.time = Math.min(end, t + dt * m);
    if (edge - this.time < 1e-6 * m) this.time = edge;
    this.record();
    return this.time - t;
  }

  /** 暦を until まで進める（描画を待たない） */
  run(until = YEAR) {
    while (this.time < Math.min(until, YEAR) - 1e-9) this.tick(until);
  }

  /** 1年を240に分けた節目ごとに、地面の高さを残す（巻き戻しの再生用） */
  record() {
    const every = YEAR / 240, last = this.history[this.history.length - 1];
    if (this.time - last.time >= every || (this.over && last.time < this.time)) this.history.push({ time: this.time, ground: Float32Array.from(this.ground()) });
  }

  /** 水の収支（m³）。入った = しみ込み + 蒸発 + 縁から出た + 地面に残る */
  waterLedger() {
    const { book, water: w } = this;
    return { rain: book.rain, spring: book.spring, soaked: book.soaked + book.cleared, evaporated: book.evaporated, out: w.volumeOut, left: this.surface() };
  }

  /** 1年の変わり方のまとめ */
  summary() {
    const now = this.ground(), area = this.dx * this.dx, { start } = this;
    let cut = 0, fill = 0, deepest = 0, highest = 0;
    for (let i = 0; i < now.length; i++) {
      const d = now[i] - start[i];
      if (d < 0) { cut -= d * area; deepest = Math.min(deepest, d); } else { fill += d * area; highest = Math.max(highest, d); }
    }
    const lost = this.sediment.ledger().reduce((a, g) => a + g.out, 0);
    return { cut, fill, deepest, highest, lost: lost / this.sediment.solid, rainfall: this.weather.between(0, Math.min(this.time, YEAR)) };
  }
}
