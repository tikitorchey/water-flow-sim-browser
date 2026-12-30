// 広い範囲の粗いマスの計算（range.js）の中に、細かいマスの谷（水・土砂・岩・斜面・滝をつないだ計算）を窓として入れる。
//
// つなぎ方（どの縁も同じ決まりで扱い、「本流」「支流」「下流端」という処理はない）
//   粗い → 細かい
//     1. 窓の外のマスから窓へ流れ込む水と土砂を、そのマスごとに、窓の縁のいちばん低い所へ水源として入れる。
//        水量は「集水面積 × 雨の流出量 ÷ 洪水の割合」（洪水の間に1年分の水が流れる。hydraulics と同じ考え方）、
//        土砂は粗い計算がそのマスから出す土砂を、洪水の時間で割る。
//     2. 窓の縁（細かいマスの外周1列）の高さは、縁のすぐ外の粗いマスの高さを、縁に沿って補間した値にする。
//        窓から水が出ていく縁では、これが川の下流端の高さ（侵食基準面）になり、粗い計算の下流が下がれば、窓の中の川も削り込む。
//     3. 窓の中も、粗い計算と同じ速さで隆起する。
//   細かい → 粗い
//     4. 窓の中の粗いマスの高さは、そのマスの中のいちばん低い細かいマス（川筋）にする。粗いマスの高さは、
//        水の行き先を決めるのに使うからで、平均にすると、谷底より高い「せき」になって上流に湖ができる。
//        体積は細かい計算の側で数え（volume()）、粗いマスの高さからは数えない。堆積物の厚さは平均。
//     5. 窓から出ていく土砂は、体積の収支から決める: 流れ込んだ土砂 + 隆起した体積 + 窓の中で減った体積。
//        これを、窓から水が出ていく先の粗いマスへ、出ていく水の割合で渡す。
//        細かい計算の中の早回し（土砂と岩の時計のずれ、world.js）にかかわらず、粗い計算の体積は保たれる。
//   時間
//     粗い計算を interval 年進めるごとに、細かい計算を暦で同じ年数だけ回す。

import { Bedrock } from './bedrock.js';
import { Boulders } from './boulders.js';
import { Falls } from './falls.js';
import { GRAINS } from './linked-scenes.js';
import { Plucking } from './pluck.js';
import { Sediment } from './sediment.js';
import { Slopes } from './slopes.js';
import { Walls } from './walls.js';
import { Water } from './water.js';

const YEAR = 3.156e7;

/**
 * 細かいマスの窓の計算を作る。縁はどこも水が流れ出られる。
 * @param {object} o
 * @param {number} o.nx @param {number} o.ny @param {number} o.dx
 * @param {Float64Array} o.rock 岩盤の高さ（m） @param {Float64Array} [o.loose] 堆積物の厚さ（m）
 * @param {import('./strata.js').Strata} o.strata 窓のマスで引く地層（strata.view）
 */
export function createPatch({ nx, ny, dx, rock, loose, strata, flood = 0.1, haste = 20, rockHaste = 3000, mix = [0.5, 0.4, 0.1], walls = {}, falls = {}, slopes = {}, pluck = {}, boulders = {} }) {
  const open = { type: 'open' };
  const water = new Water({ nx, ny, dx, bed: rock, manning: 0.035, edges: { north: open, south: open, west: open, east: open } });
  const sediment = new Sediment(water, { grains: GRAINS, rock, haste });
  if (loose) {
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const i = water.at(x, y), h = loose[y * nx + x];
      if (h > 0) { for (let k = 0; k < mix.length; k++) sediment.deep[k][i] = h * sediment.solid * mix[k]; sediment.settle(i); }
    }
  }
  const bedrock = new Bedrock(sediment, { strata, haste: rockHaste, flood });
  return {
    world: bedrock.world, water, sediment, bedrock, nx, ny, dx, mix,
    falls: falls ? new Falls(bedrock, falls) : null,
    walls: walls ? new Walls(bedrock, walls) : null,
    slopes: slopes ? new Slopes(bedrock, slopes) : null,
    pluck: pluck ? new Plucking(bedrock, pluck) : null,
    boulders: boulders ? new Boulders(bedrock, boulders) : null,
  };
}

export class Nest {
  /**
   * @param {import('./range.js').Range} range 粗いマスの計算。地層 strata を持つこと
   * @param {object} o
   * @param {number} o.x0 @param {number} o.y0 窓の北西の角の粗いマス
   * @param {number} o.cols @param {number} o.rows 窓の大きさ（粗いマスの数）
   * @param {number} [o.ratio] 粗いマス1つを、細かいマス何個で割るか
   * @param {number} [o.interval] 細かい計算と高さをやりとりする間隔（暦の年）
   * @param {number} [o.runoff] 雨のうち川へ流れる量（m/年）
   * @param {number} [o.flood] 洪水の割合
   * @param {object} [o.patch] createPatch へ渡す追加の設定
   */
  constructor(range, { x0, y0, cols, rows, ratio = 20, interval = 100, runoff = 0.975, flood = 0.1, patch = {} }) {
    Object.assign(this, { range, x0, y0, cols, rows, ratio, interval, runoff, flood });
    const C = range.dx, dx = C / ratio, nx = cols * ratio, ny = rows * ratio;
    Object.assign(this, { nx, ny, dx });
    this.cells = [];
    for (let y = y0; y < y0 + rows; y++) for (let x = x0; x < x0 + cols; x++) { const k = y * range.nx + x; this.cells.push(k); range.frozen[k] = 1; }
    // 細かいマスの中心の、粗い計算での位置（マス単位、粗いマスの中心が整数）
    const ground = this.sample(range.z), soil = this.sample(range.soil);
    this.carve(ground);
    const rock = ground.map((g, i) => g - soil[i] + 0.02 * frac(Math.sin(i * 12.9898) * 43758.5453));
    const strata = range.strata.view(dx, [x0 * C + dx / 2, y0 * C + dx / 2]);
    this.patch = createPatch({ nx, ny, dx, rock, loose: soil, strata, flood, ...patch });
    this.ring = [];
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (x === 0 || y === 0 || x === nx - 1 || y === ny - 1) this.ring.push([x, y]);
    this.lifted = this.taken = this.released = this.short = 0; // 窓の隆起・受け取った土砂・渡した土砂・足りなかった分（m³）
    this.time = 0;
    this.feedback();
  }

  /**
   * 補間した地面に、粗い計算の川筋を刻む。補間だけでは、マス1つの幅の谷底がならされて、川がとぎれる。
   * 窓の中か、窓へ流れ込むマスから、流れていく先のマスへ、中心どうしを結ぶ線の上の細かいマスを、両端の高さを結ぶ線まで下げる
   */
  carve(ground) {
    const { range: r, x0, y0, ratio, nx, ny } = this;
    r.route();
    const inside = (k) => { const x = k % r.nx, y = (k / r.nx) | 0; return x >= x0 && x < x0 + this.cols && y >= y0 && y < y0 + this.rows; };
    const line = (a, b) => {
      const ax = ((a % r.nx) - x0 + 0.5) * ratio, ay = (((a / r.nx) | 0) - y0 + 0.5) * ratio, bx = ((b % r.nx) - x0 + 0.5) * ratio, by = (((b / r.nx) | 0) - y0 + 0.5) * ratio;
      const steps = Math.ceil(Math.hypot(bx - ax, by - ay) * 2) + 1;
      for (let q = 0; q <= steps; q++) {
        const t = q / steps, cx = Math.floor(ax + (bx - ax) * t), cy = Math.floor(ay + (by - ay) * t);
        const h = r.z[a] + (r.z[b] - r.z[a]) * t;
        // 幅3マス。水は縦横の隣にしか流れないので、斜めの線でもとぎれないようにする
        for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
          if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
          ground[y * nx + x] = Math.min(ground[y * nx + x], h);
        }
      }
    };
    for (let k = 0; k < r.z.length; k++) {
      if (r.first[k] < 0 || r.area[k] < 20 * r.dx ** 2) continue; // 川とみなす広さ（upland.js の channel）
      const a = r.share[k] > 0.5 ? r.second[k] : r.first[k];
      if (inside(k) || inside(a)) line(k, a);
    }
  }

  /** 粗いマスの値 values を、細かいマスの中心へ双一次補間する */
  sample(values) {
    const { range: r, x0, y0, nx, ny, ratio } = this, out = new Float64Array(nx * ny);
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const cx = x0 + (x + 0.5) / ratio - 0.5, cy = y0 + (y + 0.5) / ratio - 0.5;
      const ax = Math.max(0, Math.min(r.nx - 2, Math.floor(cx))), ay = Math.max(0, Math.min(r.ny - 2, Math.floor(cy)));
      const fx = Math.min(1, Math.max(0, cx - ax)), fy = Math.min(1, Math.max(0, cy - ay));
      const v = (i, j) => values[j * r.nx + i];
      out[y * nx + x] = (1 - fy) * ((1 - fx) * v(ax, ay) + fx * v(ax + 1, ay)) + fy * ((1 - fx) * v(ax, ay + 1) + fx * v(ax + 1, ay + 1));
    }
    return out;
  }

  /** 窓の中の地面の体積（m³） */
  volume() {
    const { water: w } = this.patch; let v = 0;
    for (let y = 0; y < this.ny; y++) for (let x = 0; x < this.nx; x++) v += w.z[w.at(x, y)];
    return v * this.dx ** 2;
  }

  /** 4. 窓の中の粗いマスの高さを、そのマスの中のいちばん低い細かいマス（外周を除く）に、堆積物の厚さを平均にする */
  feedback() {
    const { range: r, patch: { water: w, sediment: s }, x0, y0, ratio, nx, ny } = this;
    for (const k of this.cells) {
      const cx = (k % r.nx) - x0, cy = ((k / r.nx) | 0) - y0;
      let low = Infinity, l = 0;
      for (let y = cy * ratio; y < (cy + 1) * ratio; y++) for (let x = cx * ratio; x < (cx + 1) * ratio; x++) {
        const i = w.at(x, y);
        l += s.loose(i);
        if (x > 0 && y > 0 && x < nx - 1 && y < ny - 1) low = Math.min(low, w.z[i]);
      }
      r.z[k] = low; r.soil[k] = l / ratio ** 2;
    }
  }

  /**
   * 縁の細かいマス (x, y) のすぐ外にある粗いマスの高さを、縁に沿って補間する。角では2つの向きの平均。
   * 外が計算の範囲の外なら null
   */
  outside(x, y) {
    const { range: r, x0, y0, cols, rows, ratio, nx, ny } = this, z = r.z;
    const along = (fixed, cx, horizontal) => { // fixed: 外の行（または列）、cx: 縁に沿った位置（粗いマスの中心が整数）
      const limit = horizontal ? r.nx : r.ny;
      const a = Math.max(0, Math.min(limit - 2, Math.floor(cx))), f = Math.min(1, Math.max(0, cx - a));
      const v = (q) => (horizontal ? z[fixed * r.nx + q] : z[q * r.nx + fixed]);
      return (1 - f) * v(a) + f * v(a + 1);
    };
    const got = [];
    const cx = x0 + (x + 0.5) / ratio - 0.5, cy = y0 + (y + 0.5) / ratio - 0.5;
    if (y === 0 && y0 > 0) got.push(along(y0 - 1, cx, true));
    if (y === ny - 1 && y0 + rows < r.ny) got.push(along(y0 + rows, cx, true));
    if (x === 0 && x0 > 0) got.push(along(x0 - 1, cy, false));
    if (x === nx - 1 && x0 + cols < r.nx) got.push(along(x0 + cols, cy, false));
    return got.length ? got.reduce((a, b) => a + b, 0) / got.length : null;
  }

  /**
   * 1. 窓の外から流れ込む水と土砂を数え、細かい計算の水源にする。
   * 粗い計算の route() と transport() の後に呼ぶ（集水面積と、マスから出ていく土砂を使う）
   */
  inflow() {
    const { range: r, patch: { water: w, sediment: s, mix }, x0, y0, cols, rows, ratio, nx, ny } = this;
    const sources = [], feeds = [];
    let water = 0, sand = 0;
    for (let j = 0; j < r.z.length; j++) {
      if (r.frozen[j] || r.first[j] < 0) continue;
      const toward = (r.frozen[r.first[j]] ? 1 - r.share[j] : 0) + (r.frozen[r.second[j]] ? r.share[j] : 0);
      if (toward <= 0) continue;
      const q = (r.area[j] * this.runoff * toward) / (YEAR * this.flood), qs = (r.flux[j] * toward) / (YEAR * this.flood);
      // 窓の縁のうち、マス j に面する区間（外周の1列内側）の、いちばん低い細かいマス
      const jx = j % r.nx, jy = (j / r.nx) | 0;
      const sx = jx < x0 ? 1 : jx >= x0 + cols ? nx - 2 : null, sy = jy < y0 ? 1 : jy >= y0 + rows ? ny - 2 : null;
      const kx = Math.min(cols - 1, Math.max(0, jx - x0)), ky = Math.min(rows - 1, Math.max(0, jy - y0));
      const span = [];
      if (sx != null && sy != null) span.push([sx, sy]);
      else if (sx != null) for (let y = Math.max(1, ky * ratio); y < Math.min(ny - 1, (ky + 1) * ratio); y++) span.push([sx, y]);
      else for (let x = Math.max(1, kx * ratio); x < Math.min(nx - 1, (kx + 1) * ratio); x++) span.push([x, sy]);
      let best = span[0];
      for (const p of span) if (w.z[w.at(p[0], p[1])] < w.z[w.at(best[0], best[1])]) best = p;
      sources.push({ x: best[0], y: best[1], rate: q, radius: 0.5 });
      feeds.push({ x: best[0], y: best[1], rates: mix.map((m) => m * qs) });
      water += q; sand += (r.flux[j] * toward);
    }
    w.setSources(sources);
    s.setFeed(feeds);
    this.entering = { water, sand, count: sources.length }; // m³/秒（洪水の間）、m³/年、入口の数
    return this.entering;
  }

  /** 2. 窓の縁の高さを、粗い計算の高さを補間した値にする。3. 窓を隆起させる */
  edges(years) {
    const { range: r, patch: { water: w, sediment: s } } = this;
    // 3. 隆起: 窓の中の粗いマスの平均の速さで、細かいマスの岩を持ち上げる
    let u = 0;
    for (const k of this.cells) u += r.rise[k];
    u /= this.cells.length;
    const up = u * years;
    if (up !== 0) {
      for (let y = 0; y < this.ny; y++) for (let x = 0; x < this.nx; x++) { const i = w.at(x, y); s.rock[i] += up; s.settle(i); }
      if (s.outlets) for (const [i, level] of s.outlets) s.outlets.set(i, level + up);
      this.lifted += up * this.nx * this.ny * this.dx ** 2;
    }
    // 2. 縁: すぐ外の粗いマスの高さ。堆積物は残し、岩の高さで合わせる（縁の岩は、細かい計算では削れない）
    if (!s.outlets) s.fixOutlets();
    for (const [x, y] of this.ring) {
      const h = this.outside(x, y);
      if (h == null) continue;
      const i = w.at(x, y);
      s.rock[i] = h - s.loose(i);
      s.settle(i);
      s.outlets.set(i, w.z[i]);
    }
  }

  /** 粗い計算と細かい計算を、暦で years 年（interval の倍数）進める */
  run(years) {
    const { range: r, patch } = this, { world, sediment: s } = patch;
    for (let done = 0; done < years - 1e-9; done += this.interval) {
      const dt = this.interval, before = this.volume();
      r.step(dt);
      // 粗い計算が窓へ流し込んだ土砂（窓のマスに入った量）
      let intake = 0;
      for (const k of this.cells) intake += r.intake[k];
      const handed = r.handed - (this.handedSeen ?? 0); // 斜面から窓へずり落ちた土（負なら窓から外へ）
      this.handedSeen = r.handed;
      this.inflow();
      const lifted = this.lifted;
      this.edges(dt);
      const end = world.date + dt * YEAR;
      while (world.date < end) s.step();
      this.feedback();
      // 5. 窓から出ていく土砂 = 流れ込んだ + 隆起した + 窓の中で減った
      const out = intake * dt + handed + (this.lifted - lifted) + (before - this.volume());
      this.taken += intake * dt + handed;
      this.release(Math.max(0, out) / dt);
      if (out < 0) this.short -= out;
      this.time += dt;
    }
  }

  /** 窓から出ていく土砂（m³/年）を、窓から水が出ていく先の粗いマスへ、出ていく水の割合で渡す（次の粗い計算で入る） */
  release(rate) {
    const r = this.range, to = new Map();
    let total = 0;
    for (const k of this.cells) {
      const a = r.first[k], b = r.second[k], s = r.share[k];
      if (a < 0) continue;
      if (!r.frozen[a]) { const v = r.area[k] * (1 - s); to.set(a, (to.get(a) ?? 0) + v); total += v; }
      if (s > 0 && !r.frozen[b]) { const v = r.area[k] * s; to.set(b, (to.get(b) ?? 0) + v); total += v; }
    }
    r.extra.fill(0);
    if (total > 0) for (const [k, v] of to) r.extra[k] = (rate * v) / total;
    this.released += rate * this.interval;
  }
}

const frac = (v) => v - Math.floor(v);
