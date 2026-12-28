// 斜面の崩れの計算。崖や斜面の一角（数十〜百 m）を、1マス 1 m ほどで解く。描画にもブラウザにも依存しない。
// 単位は m・秒・kPa（強さと水圧）・kN/m³（重さ）。
//
// 書いてある法則
//   1. 雨は地面にしみ込み、地下水となって低い方へ流れる。地下水が地面に達すると、わき出る。
//   2. 土は、粘着力と摩擦で持ちこたえる。地下水の圧力は、土の粒どうしを押し広げて摩擦を減らす。
//   3. 地面の下のあらゆる丸いすべり面について、「持ちこたえる力 ÷ 滑ろうとする力」（安全率）を求め、
//      1 を下回る塊があれば、いちばん弱いものが崩れる。
//   4. 崩れた土は粘着力を失い、摩擦で止まるまで流れ下る。
// 「崖はこの高さで崩れる」「雨が何 mm 降ったら崩れる」という決まりはない。
//
// 使っている式
//   安全率    : 簡易 Bishop 法を3次元の球面に広げたもの（Hungr, 1987。米国地質調査所の Scoops3D と同じ考え方）
//   地下水    : デュピュイの仮定による不圧地下水の式
//   流れ下る土: 底の摩擦で止まる粒の流れ（Savage & Hutter, 1989）。水の計算と同じ解き方を使う

import { GRAVITY as g, Water } from './water.js';

const WATER_WEIGHT = 9.81; // kN/m³
/** 粒の大きさほどの薄い層は流れない（m） */
const GRAIN = 0.02;
const DEGREE = Math.PI / 180;

/** 崩れた土の流れ。Water の摩擦を、流れの速さによらない「重さ × 摩擦係数」に置き換えたもの */
export class Debris extends Water {
  constructor({ friction, ...rest }) {
    super({ ...rest, manning: 0 });
    this.friction = friction;
  }

  fill(...how) {
    super.fill(...how);
    this.top = -Infinity;
    for (let i = 0; i < this.size; i++) if (this.h[i] > 0) this.top = Math.max(this.top, this.z[i] + this.h[i]);
  }

  advance(dt) {
    const out = super.advance(dt), { ny, h, hu, hv, z, stride, row, dx } = this;
    for (let y = 0; y < ny; y++) {
      for (let i = this.at(row.lo[y], y), end = this.at(row.hi[y], y); i <= end; i++) {
        const d = h[i];
        if (d <= GRAIN) { hu[i] = hv[i] = 0; continue; }
        // 急な斜面では、重さのうち斜面を押す分も、水平に進む分も小さくなる
        const sx = this.tilt(i, 1), sy = this.tilt(i, stride);
        const k = 1 / (1 + ((z[i + 1] - z[i - 1]) ** 2 + (z[i + stride] - z[i - stride]) ** 2) / (4 * dx * dx));
        const a = hu[i] + dt * g * d * sx * (1 - k), b = hv[i] + dt * g * d * sy * (1 - k);
        const speed = Math.hypot(a, b), brake = dt * g * d * this.friction * k;
        // どの土も、いちばん高い所から落ちた速さは超えない（エネルギーの保存）。1マスだけの急な段差での暴走を防ぐ
        const limit = d * Math.sqrt(2 * g * Math.max(0, this.top - z[i] - d));
        const f = speed > brake ? Math.min(speed - brake, limit) / speed : 0;
        hu[i] = a * f; hv[i] = b * f;
      }
    }
    return out;
  }

  /** 土の表面の傾き。土のない隣が壁になっている側は、水平とみなす */
  tilt(i, step) {
    const { h, z } = this, own = h[i] + z[i];
    const level = (j) => (h[j] <= GRAIN && z[j] > own ? own : h[j] + z[j]);
    return (level(i + step) - level(i - step)) / (2 * this.dx);
  }

  /** 土全体で平均した速さ（m/s） */
  pace() {
    let moving = 0, all = 0;
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0, i = this.at(0, y); x < this.nx; x++, i++) { moving += Math.hypot(this.hu[i], this.hv[i]); all += this.h[i]; }
    }
    return all > 0 ? moving / all : 0;
  }
}

/** 次々に違う数を返す。同じ種からは同じ並びになる */
function dice(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Hillside {
  /**
   * @param {object} o
   * @param {number} o.nx @param {number} o.ny 1 なら、奥行き方向に同じ形が続く2次元の斜面
   * @param {number} o.dx マスの大きさ（m）
   * @param {ArrayLike<number>} o.ground 地面の高さ（m）
   * @param {ArrayLike<number>} o.rock 滑らない固い岩の高さ（m）
   * @param {{cohesion:number, friction:number, weight:number}} o.earth 崩れる前の土。粘着力 kPa、摩擦角 °、重さ kN/m³
   * @param {{friction:number, weight:number}} [o.loose] 崩れた後の土。粘着力はない
   * @param {number} [o.runout] 流れ下っている間の摩擦角（°）
   * @param {number} [o.swell] 崩れるとかさが何倍になるか
   * @param {number} [o.conductivity] 水のしみ込みやすさ（m/s）
   * @param {number} [o.pores] 水が出入りできる隙間の割合
   * @param {ArrayLike<number>} [o.table] 地下水面の高さ（m）。省くと岩の上まで乾いている
   * @param {(i:number, z:number) => number[]} [o.mass] 場所で強さが変わるとき、マス i・高さ z の [粘着力 kPa, 摩擦係数 tanφ]。
   *   すべり面の底の高さで呼ぶ（地層ごとに強さが違う崖のため）。省くと earth の値
   */
  constructor({ nx, ny, dx, ground, rock, earth, loose = { friction: 35, weight: 17 }, runout = 28, swell = 1.15, conductivity = 2e-5, pores = 0.1, table, seed = 1, mass = null }) {
    Object.assign(this, { nx, ny, dx, earth, loose, runout, swell, conductivity, pores, mass });
    this.z = Float64Array.from(ground);
    this.rock = Float64Array.from(rock);
    this.debris = new Float64Array(nx * ny); // 地面のうち、崩れてたまった土の厚さ
    this.table = table ? Float64Array.from(table, (v, i) => Math.min(v, ground[i])) : Float64Array.from(rock);
    this.spring = new Float64Array(nx * ny); // わき出る水（m/s）
    this.safety = new Float64Array(nx * ny).fill(9); // そのマスを通るすべり面の、いちばん小さい安全率
    this.random = dice(seed);
    this.held = []; // 川や湖に接していて、地下水面が動かないマス。[番号, 高さ]
    this.memory = []; // 前の探索で見つけた弱いすべり面。次の探索の出発点にする
    this.time = 0; // 秒
    this.fallen = 0; // 崩れた回数
    // すべり面の内側の柱を並べておく作業用
    for (const key of ['weigh', 'lift', 'arm', 'cosine', 'reach', 'hold', 'grip']) this[key] = new Float64Array(nx * ny);
  }

  // ---- 地下水 ----

  /** 地下水を time 秒進める。rain は雨の強さ（m/s） */
  seep(time, rain) {
    const { nx, ny, dx, z, rock, table, spring, conductivity: K, pores } = this;
    let deep = 0.5;
    for (let i = 0; i < z.length; i++) deep = Math.max(deep, table[i] - rock[i], Math.min(z[i] - rock[i], (rain * time) / pores));
    const steps = Math.max(1, Math.ceil((time * K * deep) / (0.2 * pores * dx * dx))), dt = time / steps;
    const change = new Float64Array(z.length), soak = Math.min(rain, K);
    spring.fill(0);
    for (let s = 0; s < steps; s++) {
      change.fill(soak * dt);
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const i = y * nx + x;
          for (const j of [x < nx - 1 ? i + 1 : -1, y < ny - 1 ? i + nx : -1]) {
            if (j < 0) continue;
            const drop = table[i] - table[j], up = drop > 0 ? i : j;
            const wet = Math.max(0, table[up] - Math.max(rock[i], rock[j]));
            const v = (K * wet * drop * dt) / (dx * dx);
            change[i] -= v; change[j] += v;
          }
        }
      }
      for (let i = 0; i < z.length; i++) {
        let t = table[i] + change[i] / pores;
        if (t > z[i]) { spring[i] += ((t - z[i]) * pores) / time; t = z[i]; }
        table[i] = Math.max(rock[i], t);
      }
      for (const [i, level] of this.held) table[i] = level;
    }
    this.time += time;
  }

  /** 弱い雨 rain（m/s）がずっと続いて落ち着いた地下水面を、時間を追わずに求める */
  calm(rain, sweeps = 600) {
    const { nx, ny, dx, z, rock, table, conductivity: K, held } = this, still = new Uint8Array(z.length);
    for (const [i, level] of held) { table[i] = level; still[i] = 1; }
    for (let s = 0; s < sweeps; s++) {
      for (let i = 0; i < z.length; i++) {
        if (still[i]) continue;
        const x = i % nx, y = (i / nx) | 0;
        let pull = 0, sum = (rain * dx * dx) / K;
        for (const j of [x > 0 ? i - 1 : -1, x < nx - 1 ? i + 1 : -1, y > 0 ? i - nx : -1, y < ny - 1 ? i + nx : -1]) {
          if (j < 0) continue;
          const wet = Math.max(1e-3, 0.5 * (table[i] - rock[i] + table[j] - rock[j]));
          pull += wet; sum += wet * table[j];
        }
        table[i] = Math.min(z[i], Math.max(rock[i], table[i] + 1.7 * (sum / pull - table[i])));
      }
    }
  }

  // ---- 崩れる塊を探す ----

  /**
   * 中心 (x, y, h)、半径 r の球面より上にある土の安全率。ny が 1 なら、奥行き方向に続く円筒として扱う。
   * 塊が小さすぎるか、岩に食い込むか、滑る向きがなければ Infinity
   */
  factor(x, y, h, r, smallest = 6) {
    const { nx, ny, dx, z, rock, debris, table, earth, loose, weigh, lift, arm, cosine, reach, hold, grip } = this;
    const x0 = Math.max(0, Math.ceil((x - r) / dx - 0.5)), x1 = Math.min(nx - 1, Math.floor((x + r) / dx - 0.5));
    const flat = ny === 1, y0 = flat ? 0 : Math.max(0, Math.ceil((y - r) / dx - 0.5)), y1 = flat ? 0 : Math.min(ny - 1, Math.floor((y + r) / dx - 0.5));
    const tanEarth = Math.tan(earth.friction * DEGREE), tanLoose = Math.tan(loose.friction * DEGREE);
    let n = 0, mx = 0, my = 0;
    for (let b = y0; b <= y1; b++) {
      const v = flat ? 0 : (b + 0.5) * dx - y;
      for (let a = x0; a <= x1; a++) {
        const u = (a + 0.5) * dx - x, s = r * r - u * u - v * v;
        if (s <= 0) continue;
        const i = b * nx + a, up = Math.sqrt(s), base = h - up, thick = z[i] - base;
        if (thick <= 0) continue;
        if (base < rock[i] - 1e-6) return Infinity;
        if (h < z[i]) return Infinity; // 球の上半分にかかる形は、滑り落ちる塊にならない
        const soft = Math.min(thick, debris[i]), w = soft * loose.weight + (thick - soft) * earth.weight;
        const inLoose = thick <= debris[i];
        weigh[n] = w; lift[n] = Math.max(0, table[i] - base) * WATER_WEIGHT;
        if (inLoose) { hold[n] = 0; grip[n] = tanLoose; } else if (this.mass) { const m = this.mass(i, base); hold[n] = m[0]; grip[n] = m[1]; } else { hold[n] = earth.cohesion; grip[n] = tanEarth; }
        cosine[n] = up / r; reach[n] = u; arm[n] = v;
        mx += w * u; my += w * v;
        // 域の縁にかかる塊は、外側がわからないので調べない
        if (a === 0 || a === nx - 1 || (!flat && (b === 0 || b === ny - 1))) return Infinity;
        n++;
      }
    }
    if (n < smallest) return Infinity;
    // 滑る向き: 塊の重さが球の中心のまわりに回そうとする向き
    const turn = Math.hypot(mx, my);
    if (turn < 1e-9) return Infinity;
    const ex = mx / turn, ey = my / turn;
    for (let k = 0; k < n; k++) {
      const along = reach[k] * ex + arm[k] * ey, side = reach[k] * ey - arm[k] * ex;
      reach[k] = along;
      arm[k] = Math.sqrt(Math.max(1e-9, r * r - side * side)); // 回転の軸からの距離
    }
    let F = 1.2;
    for (let round = 0; round < 25; round++) {
      let resist = 0;
      for (let k = 0; k < n; k++) {
        const m = Math.max(0.2, cosine[k] + ((reach[k] / arm[k]) * grip[k]) / F);
        // 水圧が重さを上回ると摩擦は0になる（引っぱる力にはならない）
        resist += (arm[k] * (hold[k] + Math.max(0, weigh[k] - lift[k]) * grip[k])) / m;
      }
      const next = resist / turn;
      if (Math.abs(next - F) < 1e-4) return next;
      F = next;
      if (F < 0.02) return F;
    }
    return F;
  }

  /** (i マスの) 斜面の下る向きと勾配 */
  fall(x, y, span) {
    const { nx, ny, dx, z } = this, c = (v, n) => Math.min(n - 1, Math.max(0, v));
    const xa = c(x - span, nx), xb = c(x + span, nx), ya = c(y - span, ny), yb = c(y + span, ny);
    return [(z[y * nx + xa] - z[y * nx + xb]) / ((xb - xa) * dx), yb > ya ? (z[ya * nx + x] - z[yb * nx + x]) / ((yb - ya) * dx) : 0];
  }

  /** すべり面を「地面の上の1点・そこでの深さ・面の傾きと向き・半径」で表し、球に直す */
  sphere([px, py, depth, dip, turn, r]) {
    const { nx, ny, dx, z } = this, a = Math.min(nx - 1, Math.max(0, Math.floor(px / dx))), b = ny === 1 ? 0 : Math.min(ny - 1, Math.max(0, Math.floor(py / dx)));
    const base = z[b * nx + a] - depth, s = Math.sin(dip);
    return [px + r * s * Math.cos(turn), ny === 1 ? 0 : py + r * s * Math.sin(turn), base + r * Math.cos(dip), r];
  }

  /**
   * いちばん崩れやすい塊を探す。でたらめに置いた面のうち弱いものを選び、少しずつ動かして、さらに弱い面へ寄せる。
   * @param {number} tries でたらめに置く数
   * @param {number} [refine] 寄せる回数
   * @returns {{factor:number, sphere:number[]}|null}
   */
  search(tries = 1500, refine = 60, smallest = 6) {
    const { nx, ny, dx, z, rock, random } = this;
    const pool = [];
    const test = (form) => {
      const sphere = this.sphere(form), factor = this.factor(...sphere, smallest);
      return { form, sphere, factor };
    };
    for (const form of this.memory) pool.push(test(form));
    for (let k = 0; k < tries; k++) {
      const a = (random() * nx) | 0, b = (random() * ny) | 0, i = b * nx + a;
      const span = 1 + ((random() * random() * 20) / dx | 0), [sx, sy] = this.fall(a, b, span), steep = Math.hypot(sx, sy);
      if (steep < 0.1) continue;
      const deepest = z[i] - rock[i];
      if (deepest < 0.3) continue;
      const depth = Math.min(deepest, Math.max(0.3, random() ** 2 * Math.min(deepest, 40)));
      const dip = Math.atan(steep) * (0.4 + 0.7 * random());
      const r = depth * (1.5 + 12 * random() ** 2) + 2 * dx;
      const form = [(a + random()) * dx, ny === 1 ? 0 : (b + random()) * dx, depth, dip, Math.atan2(sy, sx), r];
      pool.push(test(form));
    }
    const paint = ({ sphere, factor }) => { if (factor < Infinity) this.mark(sphere, factor); };
    pool.forEach(paint);
    pool.sort((p, q) => p.factor - q.factor);
    // 似た場所ばかりにならないよう、離れたものを選んで寄せる
    const picked = [];
    for (const p of pool) {
      if (p.factor === Infinity || picked.length >= 8) break;
      if (picked.every((q) => Math.hypot(p.form[0] - q.form[0], p.form[1] - q.form[1]) > 6 * dx)) picked.push(p);
    }
    for (let k = 0; k < picked.length; k++) {
      let p = picked[k], step = 0.25;
      for (let t = 0; t < refine; t++) {
        const f = p.form, w = () => (random() - 0.5) * 2 * step, size = f[5];
        const next = test([f[0] + w() * size, ny === 1 ? 0 : f[1] + w() * size, Math.max(0.2, f[2] * (1 + w())), Math.min(1.5, Math.max(0.05, f[3] + w())), f[4] + w(), Math.max(1.5 * dx, f[5] * (1 + w()))]);
        if (next.factor < p.factor) p = next; else step = Math.max(0.01, step * 0.96);
      }
      paint(p);
      picked[k] = p;
    }
    picked.sort((p, q) => p.factor - q.factor);
    this.memory = picked.map((p) => p.form);
    return picked[0] ?? null;
  }

  /** 安全率の地図に書き込む */
  mark([x, y, h, r], factor) {
    this.inside(x, y, h, r, (i) => { if (factor < this.safety[i]) this.safety[i] = factor; });
  }

  inside(x, y, h, r, visit) {
    const { nx, ny, dx, z } = this, flat = ny === 1;
    for (let b = 0; b < ny; b++) {
      const v = flat ? 0 : (b + 0.5) * dx - y;
      if (Math.abs(v) >= r) continue;
      for (let a = Math.max(0, Math.floor((x - r) / dx)); a <= Math.min(nx - 1, (x + r) / dx); a++) {
        const u = (a + 0.5) * dx - x, s = r * r - u * u - v * v, i = b * nx + a;
        if (s <= 0) continue;
        const thick = z[i] - h + Math.sqrt(s);
        if (thick > 0) visit(i, thick);
      }
    }
  }

  // ---- 崩れて流れ下る ----

  /** すべり面より上の土を地面から外し、流れる土に変える。@returns 崩れた体積（m³、崩れる前のかさ） */
  release([x, y, h, r]) {
    const { nx, ny, dx, z, debris, table, swell } = this, flow = new Float64Array(nx * ny);
    let volume = 0;
    this.inside(x, y, h, r, (i, thick) => {
      const soft = Math.min(thick, debris[i]);
      flow[i] = soft + (thick - soft) * swell;
      debris[i] -= soft; z[i] -= thick;
      table[i] = Math.min(table[i], z[i]);
      volume += thick * dx * dx;
    });
    const wall = { type: 'wall' };
    this.flow = new Debris({ nx, ny, dx, bed: z, friction: Math.tan(this.runout * DEGREE), edges: ny === 1 ? { north: wall, south: wall } : {} });
    this.flow.fill((a, b) => flow[b * nx + a]);
    this.fallen++;
    return volume;
  }

  /** 流れ下る土を time 秒進める。止まったら地面に加え、true を返す */
  slide(time) {
    const { flow, nx, ny, z, debris } = this;
    if (!flow) return true;
    flow.runUntil(flow.time + time);
    if (flow.pace() > 0.1 && flow.time < 60) return false;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x, h = flow.h[flow.at(x, y)]; z[i] += h; debris[i] += h; }
    this.flow = null;
    this.safety.fill(9);
    return true;
  }

  /** 足元を川が削るときのように、高さ level・範囲 reach(x, y) の土を取り除く。@returns 除いた体積（m³） */
  undercut(depth, inside) {
    const { nx, ny, dx, z, rock, debris, table } = this;
    let taken = 0;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x, floor = inside(x, y);
        if (floor === null || z[i] <= Math.max(floor, rock[i])) continue;
        const cut = Math.min(depth, z[i] - Math.max(floor, rock[i]));
        z[i] -= cut; debris[i] = Math.max(0, debris[i] - cut); table[i] = Math.min(table[i], z[i]);
        taken += cut * dx * dx;
      }
    }
    return taken;
  }
}

/** 垂直な崖が、平らな面で滑って崩れる高さ（Culmann, 1875）。kPa、°、kN/m³ から m */
export const cliffHeight = ({ cohesion, friction, weight }) => ((4 * cohesion) / weight) * Math.tan((45 + friction / 2) * DEGREE);
