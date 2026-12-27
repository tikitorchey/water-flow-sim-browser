// 岩が削れる計算。Water（水）と組み合わせて使う。土砂の計算（sediment.js）とは独立している。単位は SI。
//
// 砂利を1粒ずつ（大きな川では、何粒かをまとめた1組ずつ）水の中で飛び跳ねさせ、岩に当たった勢いのぶんだけ岩を欠く。
//   1. 粒は、水に押される力・浮く力・重力だけで動く。水面の上へ飛び出せば、空気の中を落ちる。
//   2. 粒が岩に当たると、岩の面に垂直な向きの運動エネルギーに比例した体積が欠ける。硬い岩ほど欠けにくい。
//   3. 勢いを失った粒は止まって積もる。積もった粒の上に落ちた粒は、岩を削らない。
//   4. 止まった粒は、流れが十分に強ければまた動き出す。
// 「滝」「淵」「砂利が多すぎると削れない」という処理はなく、削る速さの上限も置かない。
//
// 使っている実験式と定数
//   欠ける体積          : 運動エネルギー ÷ 引張強度の2乗 に比例（Sklar & Dietrich, 2004; Beer & Lamb, 2021）
//   跳ね返り            : 進む速さの85%を保ち、平均25度・ばらつき14度で跳ね上がる（Niño & García, 1998 の観測）
//   粒が受ける抵抗      : Ferguson & Church (2004)
//   止まった粒の動き出し: Nakagawa & Tsujimoto (1980)

import { DRY, GRAVITY as g } from './water.js';

const NU = 1e-6; // 水の動粘性係数（m²/s）
const KARMAN = 0.41;
const SETTLING = 0.5; // 粒の少なさによる揺らぎをならす時間（秒）
const FRICTION = 0.35; // 転がる粒が川底から受ける摩擦
const WATER = 1000; // 水の密度（kg/m³）
/** 岩のヤング率（Pa）。硬さによらずほぼ同じとみなす */
const YOUNG = 5e10;
/** 岩の削れにくさの係数（無次元）。Sklar & Dietrich (2004) の理論を実測に合わせた値 */
export const RESISTANCE = 1e6;

/** 1 J の衝突で欠ける岩の体積（m³）。strength は岩の引張強度（Pa） */
export const chip = (strength, resistance = RESISTANCE) => (2 * YOUNG) / (resistance * strength * strength);

/** 自然の石が水から受ける抵抗の係数。沈む速さの式（Ferguson & Church, 2004）と同じ結果になる形 */
export function drag(re) {
  return (0.5 + 0.5 * Math.sqrt(1 + 96 / Math.max(re, 1e-3))) ** 2;
}

/**
 * 川底から高さ e での流速の、平均流速に対する比。川底ほど遅い対数分布で、深さ方向の平均が
 * 水の計算の流速（speed）に一致する。川底より下（e が負）では0
 */
export function profile(depth, speed, shear, e) {
  if (speed <= 0 || e <= 0) return 0;
  return Math.max(0, 1 + (shear / (KARMAN * speed)) * (1 + Math.log(Math.min(1, e / depth))));
}

/** 再現できる乱数（mulberry32） */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIELDS = ['px', 'py', 'pz', 'vx', 'vy', 'vz', 'many', 'roll', 'lastX', 'peak'];

export class Rock {
  /**
   * @param {import('./water.js').Water} water
   * @param {object} o
   * @param {number} o.size 粒の直径（m）
   * @param {number} [o.density] 粒の密度（kg/m³）
   * @param {number|((x:number, y:number, z:number) => number)} o.strength 岩の引張強度（Pa）。場所と高さ（m）で変えられる
   * @param {number} [o.bundle] 1組にまとめる粒の数
   * @param {number} [o.haste] 岩が削れる速さの早回し。粒と水は実時間で動く
   * @param {number} [o.seed]
   */
  constructor(water, { size, density = 2650, strength, bundle = 1, haste = 1, seed = 1, porosity = 0.35, repose = 0.7, resistance = RESISTANCE, pocket = 0.134, smooth = 0.134 }) {
    Object.assign(this, { water, size, density, bundle, haste, repose, resistance, pocket, smooth });
    this.solid = 1 - porosity;
    this.strength = typeof strength === 'function' ? strength : () => strength;
    this.grain = (Math.PI / 6) * size ** 3; // 1粒の体積（m³）
    this.excess = density / WATER - 1;
    this.rock = Float64Array.from(water.z); // 岩の表面の高さ（m）
    this.rest = new Float64Array(water.size); // 止まっている粒の量（隙間を除く厚さ、m）
    this.start = Float64Array.from(water.z);
    this.top = Float64Array.from(water.z); // 岩と止まった粒を合わせた、実際の川底の高さ（m）
    // 粒の下端が届く高さ。粒より狭いくぼみには入れないので、マスが粒の半径より細かいときは top より高くなる
    this.skin = this.top;
    this.touch = null; // そのとき粒が触れているマス
    const reach = Math.floor(size / 2 / water.dx);
    if (reach > 0) {
      this.skin = Float64Array.from(this.top);
      this.touch = new Int32Array(water.size);
      this.ball = [];
      for (let b = water.ny > 1 ? -reach : 0; b <= (water.ny > 1 ? reach : 0); b++) {
        for (let a = -reach; a <= reach; a++) {
          const far = Math.hypot(a, b) * water.dx;
          if (far <= size / 2) this.ball.push({ a, b, dip: size / 2 - Math.sqrt(size * size / 4 - far * far) });
        }
      }
      this.wrap();
    }
    this.push = new Float64Array(water.size); // このステップで水が粒を押した力積（m³·m/s、水の密度で割った値）
    this.borne = new Float64Array(water.size); // 粒が引き受けている、水の引きずる力（摩擦速度の2乗、m²/s²）
    this.hits = new Float64Array(water.size); // 岩に当たったエネルギーの累計（J）
    this.supply = [];
    this.owed = 0;
    this.count = 0;
    this.room(1024);
    this.rand = random(seed);
    this.fed = this.left = this.worn = 0; // 供給した粒、出ていった粒、削れた岩（m³）
    this.stats = null;
  }

  room(n) {
    for (const key of FIELDS) { const a = new Float64Array(n); if (this[key]) a.set(this[key]); this[key] = a; }
  }

  /** 平均0・ばらつき1の乱数 */
  gauss() { return Math.sqrt(-2 * Math.log(1 - this.rand())) * Math.cos(2 * Math.PI * this.rand()); }

  /** list: [{x, y, rate, spread?}] x・y はマスの番号、rate は m³/秒（隙間を除く）、spread は横に散らす幅（マス） */
  setFeed(list) { this.supply = list.map((f) => ({ spread: 0, owed: 0, ...f })); }

  /** 砂利を積んでおく。thickness は隙間を含む厚さ（m） */
  cover(thickness) {
    const { water: w } = this;
    for (let y = 0; y < w.ny; y++) for (let x = 0; x < w.nx; x++) { const i = w.at(x, y); this.rest[i] = thickness(x, y) * this.solid; this.settle(i); }
  }

  settle(i) { this.top[i] = this.rock[i] + this.rest[i] / this.solid; }

  /** 粒が触れる面を求め直す */
  wrap() {
    const { water: w, top, skin, touch, ball } = this, { nx, ny } = w;
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < nx; x++, i++) {
        let best = top[i], from = i;
        for (const { a, b, dip } of ball) {
          if (x + a < 0 || x + a >= nx || y + b < 0 || y + b >= ny) continue;
          const j = i + a + b * w.stride;
          if (top[j] - dip > best) { best = top[j] - dip; from = j; }
        }
        skin[i] = best; touch[i] = from;
      }
    }
  }

  /**
   * 水の計算に渡す川底を求める。
   * 水面は、水深より短い凹凸にはほとんど応じず、小さなくぼみの上を飛び越える。波の理論では、
   * 波数 k の凹凸が水面に届く割合は 1/cosh(kh) ≒ 1/(1 + (kh)²/2)。この割合になるように川底をならす。
   * ならした川底より下のくぼみには、ほとんど動かない水がたまっているとみなす。
   */
  bridge(sweeps = 2) {
    const { water: w, top } = this, { z, h, nx, ny, stride, dx } = w;
    for (let s = 0; s < sweeps; s++) {
      for (let y = 0; y < ny; y++) {
        for (let e = 0; e < nx; e++) {
          const x = s & 1 ? nx - 1 - e : e, i = w.at(x, y), r = (0.5 * h[i] * h[i]) / (dx * dx);
          if (r < 1e-4) { z[i] = top[i]; continue; }
          let sum = 0, n = 0;
          // 縁では、傾きがそのまま続くとみなす
          if (x > 0 && x < nx - 1) { sum += z[i - 1] + z[i + 1]; n += 2; }
          if (y > 0 && y < ny - 1) { sum += z[i - stride] + z[i + stride]; n += 2; }
          z[i] = (top[i] + r * sum) / (1 + r * n);
        }
      }
    }
  }

  /** マス i の岩が、止まった粒に覆われている割合。粒がでたらめに散らばるとしたときの値 */
  covered(i) { return 1 - Math.exp(-this.rest[i] / ((2 / 3) * this.size)); }

  add(x, y, z, vx, vy, vz, many) {
    if (this.count === this.px.length) this.room(this.count * 2);
    const n = this.count++;
    this.px[n] = x; this.py[n] = y; this.pz[n] = z;
    this.vx[n] = vx; this.vy[n] = vy; this.vz[n] = vz;
    this.many[n] = many; this.roll[n] = -1; this.lastX[n] = NaN; this.peak[n] = 0;
  }

  remove(n) {
    const last = --this.count;
    if (n !== last) for (const key of FIELDS) this[key][n] = this[key][last];
  }

  step(limit) {
    const { water: w } = this;
    this.bridge();
    const dt = w.step(limit);
    this.launch(dt);
    this.pick(dt);
    if (this.touch) this.wrap();
    this.fly(dt);
    this.lean(dt);
    if (w.steps % 16 === 0) this.slump();
    return dt;
  }

  /**
   * 粒を押した力の反作用で、川底近くの流れは弱まる（Bagnold の考え方）。
   * 粒が多いほど1粒あたりの力が減るので、運べる量には自然に限りができる。
   */
  lean(dt) {
    const { push, borne } = this, area = this.water.dx ** 2 * dt, keep = Math.exp(-dt / SETTLING);
    for (let i = 0; i < push.length; i++) {
      if (push[i] === 0 && borne[i] === 0) continue;
      borne[i] = borne[i] * keep + (Math.max(0, push[i]) / area) * (1 - keep);
      if (borne[i] < 1e-12) borne[i] = 0;
      push[i] = 0;
    }
  }

  /** 上流から粒を送る */
  launch(dt) {
    const { water: w, grain, bundle } = this;
    for (const f of this.supply) {
      f.owed += (f.rate * dt) / (grain * bundle);
      while (f.owed >= 1) {
        f.owed--;
        const y = Math.min(w.ny - 0.501, Math.max(-0.499, f.y + (this.rand() - 0.5) * f.spread)), i = w.at(Math.round(f.x), Math.round(y));
        const d = Math.max(w.h[i], DRY);
        this.add(f.x * w.dx, y * w.dx, this.top[i] + this.size * 0.5, (0.5 * w.hu[i]) / d, (0.5 * w.hv[i]) / d, 0, bundle);
        this.fed += grain * bundle;
      }
    }
  }

  /** 止まっている粒が動き出す */
  pick(dt) {
    const { water: w, rest, size, excess, grain, bundle } = this;
    const { h, hu, hv, row, dx } = w, rough = g * w.manning ** 2, pace = Math.sqrt((excess * g) / size), unit = grain * bundle, area = dx * dx;
    for (let y = 0; y < w.ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
        if (rest[i] <= 0 || h[i] <= DRY) continue;
        const d = h[i], q = Math.hypot(hu[i], hv[i]), full = (rough * q * q) / (d * d * Math.cbrt(d));
        if (full <= 0.035 * excess * g * size) continue;
        // くぼみの底では流れが弱い。粒の中心の高さでの流速の比から、粒を押す力を求める
        const part = profile(d, q / d, Math.sqrt(full), this.top[i] - w.z[i] + 0.5 * size) / profile(d, q / d, Math.sqrt(full), 0.5 * size);
        const stress = Math.max(0, full - this.borne[i]) * Math.min(1, part * part), shields = stress / (excess * g * size);
        if (shields <= 0.035) continue;
        // 表面の1粒ぶんの層だけが動ける
        let volume = Math.min(rest[i], (2 / 3) * size) * area;
        let expect = ((volume / unit) * 0.03 * shields * (1 - 0.035 / shields) ** 3) * pace * dt;
        while (expect > 0 && rest[i] > 0) {
          if (this.rand() > expect) break;
          expect -= 1;
          const take = Math.min(rest[i] * area, unit), u = 2.5 * Math.sqrt(stress);
          rest[i] = Math.max(0, rest[i] - take / area);
          this.settle(i);
          const a = (x + this.rand() - 0.5) * dx, b = (y + this.rand() - 0.5) * dx, tilt = this.angle();
          this.add(a, b, this.ground(a, b), (u * hu[i]) / q, (u * hv[i]) / q, u * tilt, take / grain);
        }
      }
    }
  }

  /** 跳ね上がる角度の正接 */
  angle() { return Math.tan(Math.min(1.3, Math.max(0.03, 0.436 + 0.247 * this.gauss()))); }

  /** 4つのマスから内挿する準備。位置は m */
  locate(x, y) {
    const { nx, ny, dx, stride } = this.water;
    const a = Math.min(nx - 1, Math.max(0, x / dx)), b = Math.min(ny - 1, Math.max(0, y / dx));
    const i = Math.min(nx - 2, a | 0), j = ny > 1 ? Math.min(ny - 2, b | 0) : 0;
    this.i = this.water.at(i, j); this.fa = a - i; this.fb = b - j; this.down = ny > 1 ? stride : 0;
  }

  mix(f) {
    const { i, fa, fb, down } = this;
    return (f[i] * (1 - fa) + f[i + 1] * fa) * (1 - fb) + (f[i + down] * (1 - fa) + f[i + down + 1] * fa) * fb;
  }

  ground(x, y) { this.locate(x, y); return this.mix(this.skin); }

  /** 粒を動かす。跳ね返るたびに岩を欠く */
  fly(dt) {
    const { water: w, size, excess, skin } = this;
    const { z, h, hu, hv, dx, nx, ny } = w, wide = (nx - 0.5) * dx;
    const inertia = excess + 1.5, rough = g * w.manning ** 2; // 粒と、一緒に動く水の重さ（水の密度との比）
    for (let n = this.count - 1; n >= 0; n--) {
      let left = dt, alive = true;
      while (left > 1e-9 && alive) {
        this.locate(this.px[n], this.py[n]);
        const { i, fa, fb, down } = this;
        const d = this.mix(h);
        const sx = ((skin[i + 1] - skin[i]) * (1 - fb) + (skin[i + down + 1] - skin[i + down]) * fb) / dx;
        const sy = down ? ((skin[i + down] - skin[i]) * (1 - fa) + (skin[i + down + 1] - skin[i + 1]) * fa) / dx : 0;
        const up = this.pz[n] - this.mix(z); // 水が流れている層の底からの高さ
        // 1回で動く距離は、粒の半分とマスの4分の1まで
        const speed = Math.hypot(this.vx[n], this.vy[n], this.vz[n]) + 0.05;
        const t = Math.min(left, Math.min(0.5 * size, 0.25 * dx) / speed + 1e-4, 0.02);
        left -= t;
        let az = -g, k = 0, wx = 0, wy = 0, wz = 0;
        if (d > DRY && up < d) {
          const ux = this.mix(hu) / d, uy = this.mix(hv) / d, u = Math.hypot(ux, uy);
          const shear = u * Math.sqrt(rough / Math.cbrt(d));
          const cell = i + (fa > 0.5 ? 1 : 0) + (fb > 0.5 ? down : 0);
          const spare = shear > 0 ? Math.sqrt(Math.max(0, 1 - this.borne[cell] / (shear * shear))) : 0;
          const mid = spare * profile(d, u, shear, up + 0.5 * size);
          wx = ux * mid; wy = uy * mid;
          // 水は、ならした川底に沿って上り下りする
          wz = wx * ((z[i + 1] - z[i]) * (1 - fb) + (z[i + down + 1] - z[i + down]) * fb) / dx
            + (down ? wy * ((z[i + down] - z[i]) * (1 - fa) + (z[i + down + 1] - z[i + 1]) * fa) / dx : 0);
          const rx = wx - this.vx[n], ry = wy - this.vy[n], rz = wz - this.vz[n], r = Math.hypot(rx, ry, rz);
          const wet = Math.min(1, (d - up) / size); // 水に沈んでいる割合
          k = (wet * 0.75 * drag((r * size) / NU) * r) / size / inertia;
          if (u > 0) this.push[cell] += (this.many[n] * this.grain * inertia * k * t * (rx * ux + ry * uy)) / u;
          az = -g * (excess + 1 - wet) / inertia;
        }
        if (this.roll[n] >= 0) {
          // 転がっている間は、揚力が重さに勝たないかぎり川底を離れない
          const len = Math.sqrt(1 + sx * sx + sy * sy), press = Math.max(0, -az / len);
          alive = this.slide(n, t, k, wx, wy, press, sx, sy, len);
          continue;
        }
        // 水の速さへ近づく（陰的に解く）
        const f = 1 / (1 + k * t);
        this.vx[n] = (this.vx[n] + t * k * wx) * f;
        this.vy[n] = (this.vy[n] + t * k * wy) * f;
        this.vz[n] = (this.vz[n] + t * (az + k * wz)) * f;
        this.px[n] += this.vx[n] * t; this.py[n] += this.vy[n] * t; this.pz[n] += this.vz[n] * t;
        this.confine(n);
        if (this.px[n] > wide) { this.leave(n); alive = false; break; }
        this.locate(this.px[n], this.py[n]);
        const floor = this.mix(skin), above = this.pz[n] - floor;
        if (above > this.peak[n]) this.peak[n] = above;
        if (above <= 0) alive = this.bounce(n, floor);
      }
    }
  }

  /** 川底を転がる粒を動かす。粒の大きさだけ進むたびに、川底の凹凸に乗り上げて跳ねる。止まったら false */
  slide(n, t, k, wx, wy, press, sx, sy, len) {
    const f = 1 / (1 + k * t), { size } = this;
    let a = (this.vx[n] + t * (k * wx - press * sx / len)) * f, b = (this.vy[n] + t * (k * wy - press * sy / len)) * f;
    const s = Math.hypot(a, b) + 1e-12, slow = Math.max(0, 1 - (FRICTION * press * t) / s);
    a *= slow; b *= slow;
    this.vx[n] = a; this.vy[n] = b;
    this.px[n] += a * t; this.py[n] += b * t;
    this.confine(n);
    if (this.px[n] > (this.water.nx - 0.5) * this.water.dx) { this.leave(n); return false; }
    this.pz[n] = this.ground(this.px[n], this.py[n]);
    this.vz[n] = a * sx + b * sy;
    this.roll[n] += s * slow * t * len;
    const { i, fa, fb, down } = this, cell = i + (fa > 0.5 ? 1 : 0) + (fb > 0.5 ? down : 0);
    if (this.roll[n] >= size) return this.hop(n, cell, s * slow, this.rand() >= this.covered(cell), sx, sy, len, Infinity);
    if (this.stuck(s * slow, this.covered(cell) < 0.5)) return this.stop(n, cell);
    return true;
  }

  /** くぼみを越える勢いがないか */
  stuck(speed, bare) { return speed * speed < 2 * g * (this.excess / (this.excess + 1.5)) * (bare ? this.smooth : this.pocket) * this.size; }

  stop(n, cell) {
    this.rest[cell] += (this.many[n] * this.grain) / this.water.dx ** 2;
    this.settle(cell);
    this.remove(n);
    return false;
  }

  leave(n) { this.left += this.many[n] * this.grain; this.remove(n); }

  /** 横と上流の縁は壁 */
  confine(n) {
    const { dx, ny } = this.water, tall = (ny - 0.5) * dx;
    if (this.py[n] < -0.5 * dx) { this.py[n] = -dx - this.py[n]; this.vy[n] *= -0.5; }
    if (this.py[n] > tall) { this.py[n] = 2 * tall - this.py[n]; this.vy[n] *= -0.5; }
    if (this.px[n] < -0.5 * dx) { this.px[n] = -0.5 * dx; this.vx[n] = Math.abs(this.vx[n]); }
  }

  /** 面に沿う速さ along の粒が、でたらめな角度で跳ね上がる。粒の大きさも跳べなければ転がる */
  hop(n, cell, along, bare, sx, sy, len, limit) {
    along *= 0.85;
    const rise = Math.min(along * this.angle(), limit), weight = (g * this.excess) / (this.excess + 1.5);
    if (this.stuck(Math.hypot(along, rise), bare)) return this.stop(n, cell);
    const v = Math.hypot(this.vx[n], this.vy[n], this.vz[n]) + 1e-12;
    this.vx[n] *= along / v; this.vy[n] *= along / v; this.vz[n] *= along / v;
    if (2 * rise * along < weight * this.size) { this.roll[n] = 0; return true; }
    this.roll[n] = -1;
    this.vx[n] -= (rise * sx) / len; this.vy[n] -= (rise * sy) / len; this.vz[n] += rise / len;
    return true;
  }

  /** 粒 n が川底に当たった。止まったら false */
  bounce(n, floor) {
    const { water: w, grain, density } = this, { dx } = w, { skin } = this, { i, fa, fb, down } = this;
    const sx = ((skin[i + 1] - skin[i]) * (1 - fb) + (skin[i + down + 1] - skin[i + down]) * fb) / dx;
    const sy = down ? ((skin[i + down] - skin[i]) * (1 - fa) + (skin[i + down + 1] - skin[i + 1]) * fa) / dx : 0;
    const len = Math.sqrt(1 + sx * sx + sy * sy), nx = -sx / len, ny = -sy / len, nz = 1 / len;
    const into = -(this.vx[n] * nx + this.vy[n] * ny + this.vz[n] * nz);
    this.pz[n] = floor;
    if (into <= 0) return true;
    const near = i + (fa > 0.5 ? 1 : 0) + (fb > 0.5 ? down : 0), cell = this.touch ? this.touch[near] : near, many = this.many[n];
    const bare = this.rand() >= this.covered(cell);
    if (this.stats) {
      const s = this.stats;
      if (this.lastX[n] === this.lastX[n]) { s.hops++; s.length += this.px[n] - this.lastX[n]; s.height += this.peak[n]; }
      s.hit++; s.into += into; s.into2 += into * into;
    }
    this.lastX[n] = this.px[n]; this.peak[n] = 0;
    if (bare) {
      const energy = 0.5 * density * grain * many * into * into;
      this.hits[cell] += energy;
      const y = ((cell - w.at(0, 0)) / w.stride) | 0, x = cell - w.at(0, y);
      const volume = energy * chip(this.strength(x, y, this.rock[cell]), this.resistance) * this.haste;
      this.worn += volume;
      this.rock[cell] -= volume / (dx * dx);
      this.settle(cell);
    }
    // 面に垂直な勢いを失い、面に沿う勢いの一部が跳ね上がりに変わる。当たる前より速くはならない
    this.vx[n] += into * nx; this.vy[n] += into * ny; this.vz[n] += into * nz;
    const along = Math.hypot(this.vx[n], this.vy[n], this.vz[n]);
    return this.hop(n, cell, along, bare, sx, sy, len, Math.sqrt(0.2775 * along * along + into * into));
  }

  /** 急すぎる砂利の山を崩す */
  slump() {
    const { water: w, rest, solid, repose, top } = this, { nx, ny, stride, dx } = w;
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < nx; x++, i++) {
        for (let d = 0; d < 2; d++) {
          if (d ? y === ny - 1 : x === nx - 1) continue;
          const j = i + (d ? stride : 1), drop = top[i] - top[j], over = Math.abs(drop) - repose * dx;
          if (over <= 0) continue;
          const from = drop > 0 ? i : j, to = drop > 0 ? j : i, m = Math.min(rest[from], 0.3 * over * solid);
          if (m <= 0) continue;
          rest[from] -= m; rest[to] += m;
          this.settle(from); this.settle(to);
        }
      }
    }
  }

  /** 粒の収支（m³） */
  ledger() {
    const { water: w } = this;
    let rest = 0, moving = 0;
    for (let y = 0; y < w.ny; y++) for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) rest += this.rest[i];
    for (let n = 0; n < this.count; n++) moving += this.many[n];
    return { fed: this.fed, rest: rest * w.dx ** 2, moving: moving * this.grain, out: this.left };
  }
}
