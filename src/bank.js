// 砂利の川と岸の計算。Water と組み合わせ、川底と岸の形の変化を解く。単位は SI。描画にもブラウザにも依存しない。
//
// 書いてある法則
//   1. 砂利は増えも減りもしない。川底を引きずる力が限界を超えた分だけ、川底を転がる。
//   2. 流れが曲がると、表面の水は外へ、底の水は内へ寄る。底の砂利は内へ引かれる。
//   3. 転がる砂利は、重力で低い方へも引かれる。傾いた川底では、動き出す限界も変わる。
//   4. 足元を掘られて、土が支えられる高さと傾きを超えた岸は、崩れて川へ落ちる。
//   5. 長く水をかぶらなかった砂利の上には草木が根を張り、土の強さが戻る（強さと年数を選べる）。
// 「外岸は削れる」「内岸に砂がたまる」「蛇行する」「網状になる」という処理はない。
//
// 使っている式
//   転がる砂利     : Wong & Parker (2006)
//   底の流れの向き : tan δ = A h / R、A = 2/κ² (1 − √g/(κC))（Struiksma et al., 1985）
//                    強さは、流れが少し進む間に遅れてつり合う（Kalkwijk & Booij, 1986）
//   横の傾きの効き : 砂利の動く向き = 底の流れの向き − 傾き / (a √(θ/θc))（Ikeda, 1982）。a = 1/1.5
//   川底の粗さ     : マニングの係数 = 粒径^(1/6) / 21.1（Strickler）
//   岸が立つ高さ   : Culmann の式（landslide.js の cliffHeight と同じ）

import { cliffHeight } from './landslide.js';
import { bedload, CRITICAL, QUARTZ } from './sediment.js';
import { DRY, GRAVITY as g, Water } from './water.js';

const KARMAN = 0.41;
const minmod = (a, b) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);
/** これより浅い水では砂利は動かない（m） */
const SHALLOW = 0.03;

export const strickler = (size) => size ** (1 / 6) / 21.1;

/**
 * 下流端が上流端につながり、同じ川が続いているとみなす区間。区間の入り口や出口で決めた条件が、川の形に影響しない。
 * 地面は下流へ勾配 slope で下り続ける。水量は、水を少しずつ足し引きして flow に保つ
 */
export class Reach extends Water {
  constructor({ slope, flow, ...rest }) {
    const wall = { type: 'wall' };
    super({ ...rest, edges: { north: wall, south: wall, west: wall, east: wall } }); // 左右の仮のマスは applyEdges で上書きする
    this.drop = slope * this.nx * this.dx;
    this.flow = flow;
  }

  /** 左右の仮のマスに、反対の端の値を写す。lift は上流側で足す高さ */
  wrap(array, lift = 0) {
    const { nx, ny } = this;
    for (let y = 0; y < ny; y++) {
      const a = this.at(0, y), b = this.at(nx, y);
      for (let p = 0; p < 2; p++) { array[a - 1 - p] = array[b - 1 - p] + lift; array[b + p] = array[a + p] - lift; }
    }
  }

  /** 水のある範囲も、左右の端をまたいで広げる */
  stableStep() {
    const dt = super.stableStep(), { nx, ny, row, col } = this;
    for (let y = 0; y < ny; y++) if (row.hi[y] >= row.lo[y]) { row.lo[y] = 0; row.hi[y] = nx - 1; }
    let lo = ny, hi = -1;
    const ends = [0, 1, nx - 2, nx - 1].filter((x) => x >= 0);
    for (const x of ends) { lo = Math.min(lo, col.lo[x]); hi = Math.max(hi, col.hi[x]); }
    for (const x of ends) { col.lo[x] = lo; col.hi[x] = hi; }
    return dt;
  }

  applyEdges() {
    super.applyEdges();
    this.wrap(this.z, this.drop); this.wrap(this.h); this.wrap(this.hu); this.wrap(this.hv);
  }

  /** 今の水量（m³/s）。区間の平均 */
  discharge() {
    let sum = 0;
    for (let y = 0; y < this.ny; y++) for (let x = 0, i = this.at(0, y); x < this.nx; x++, i++) sum += this.hu[i];
    return (sum * this.dx) / this.nx;
  }

  step(limit) {
    const dt = super.step(limit), { h, hu, hv, nx, ny } = this;
    // 水量のずれを、水面を少し上げ下げして直す
    const off = Math.max(-1, Math.min(1, 1 - this.discharge() / this.flow));
    let deep = 0, wet = 0;
    for (let y = 0; y < ny; y++) for (let x = 0, i = this.at(0, y); x < nx; x++, i++) if (h[i] > 0.05) { deep += h[i]; wet++; }
    const add = off * (deep / Math.max(1, wet)) * Math.min(0.05, dt / 60);
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = this.at(0, y); x < nx; x++, i++) {
        if (h[i] <= 0.05) continue;
        const d = Math.max(DRY, h[i] + add), k = d / h[i];
        h[i] = d; hu[i] *= k; hv[i] *= k;
        this.volumeIn += (d - h[i]) * this.dx ** 2;
      }
    }
    return dt;
  }
}

export class River {
  /**
   * @param {import('./water.js').Water} water
   * @param {object} o
   * @param {number} o.grain 砂利の直径（m）
   * @param {ArrayLike<number>} [o.rock] 削れない岩の高さ（m）。省くと、どこまでも砂利
   * @param {{cohesion:number, tough?:number, friction?:number, weight?:number}} [o.bank] 岸の土の強さ。粘着力 kPa、草木の根で動き出す限界が何倍になるか
   * @param {number} [o.growth] 乾いた砂利に草木が根づき、岸の強さが戻るまでの時間（秒、早回し後）
   * @param {number} [o.repose] 水中の砂利が崩れずにいられる勾配
   * @param {number} [o.porosity]
   * @param {number} [o.haste] 地形変化の早回し
   * @param {boolean} [o.spiral] 曲がりの底向きの流れを入れるか
   * @param {number} [o.feed] 上流端から送る砂利（隙間を除いた m³/秒）。water が Reach なら使わない
   */
  constructor(water, { grain, rock, bank = { cohesion: 0 }, growth = Infinity, repose = 0.7, porosity = 0.35, haste = 1, spiral = true, feed = 0, sideways = 1 / 1.5 }) {
    Object.assign(this, { water, grain, growth, repose, haste, spiral, feed, sideways });
    this.solid = 1 - porosity;
    this.loop = water instanceof Reach;
    const { size, nx, ny } = water;
    this.stand = bank.cohesion > 0 ? cliffHeight({ friction: 30, weight: 18, ...bank }) : 0; // 岸が垂直に立つ高さ（m）
    this.tough = bank.tough ?? 1;
    this.firm = new Float64Array(size).fill(1); // 0: 崩れたばかりの砂利、1: 草木や粘土で固まった土
    this.rock = new Float64Array(size).fill(-Infinity);
    if (rock) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) this.rock[water.at(x, y)] = rock[y * nx + x];
    for (const key of ['swirl', 'next', 'qx', 'qy', 'pull', 'speed', 'ax', 'ay', 'theta', 'change', 'curve']) this[key] = new Float64Array(size);
    // swirl: 底向きの流れの強さ（m/s）。正なら、進む向きの左（y が増える側）へ曲がっている
    this.pending = this.rounds = this.jump = 0;
    this.out = this.fed = this.toppled = 0; // 下流端を通った量、上流から送った量、岸から崩れ落ちた量（m³、隙間を含む）
  }

  step(limit) {
    const { water: w } = this, dt = w.step(limit);
    this.pending += dt;
    if (++this.rounds % 4 === 0) {
      if (this.spiral) this.twist(this.pending);
      this.roll(this.pending * this.haste);
      this.topple();
      this.root(this.pending * this.haste);
      this.pending = 0;
      w.fx.fill(0); w.fy.fill(0);
    }
    return dt;
  }

  /** 流れの曲がりから、底向きの流れの強さを求める。流れに運ばれながら、つり合いの強さへ近づく */
  twist(dt) {
    const { water: w, swirl, next, curve } = this, { h, hu, hv, nx, ny, dx, stride: s, fx, fy, manning, row } = w, L = this.loop;
    if (L) { for (const a of [h, hu, hv, swirl, fx]) w.wrap(a); }
    const ok = (i) => h[i] > SHALLOW;
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y]; x <= row.hi[y]; x++) {
        const i = w.at(x, y);
        curve[i] = 0;
        if (!ok(i)) continue;
        const u = hu[i] / h[i], v = hv[i] / h[i], speed = Math.hypot(u, v);
        if (speed < 0.05) continue;
        // 曲がりの強さ 1/R = (u × 流れに沿った速度の変化) / 速さ³
        const diff = (q, step, low, high) => {
          const a = low && ok(i - step) ? i - step : i, b = high && ok(i + step) ? i + step : i;
          return a === b ? 0 : (q[b] / h[b] - q[a] / h[a]) / ((b - a) / step * dx);
        };
        const ux = diff(hu, 1, L || x > 0, L || x < nx - 1), uy = diff(hu, s, y > 0, y < ny - 1), vx = diff(hv, 1, L || x > 0, L || x < nx - 1), vy = diff(hv, s, y > 0, y < ny - 1);
        const bend = (u * (u * vx + v * vy) - v * (u * ux + v * uy)) / speed ** 3;
        // 半径が水深の数倍より小さい曲がりは、この式の対象外
        curve[i] = Math.max(-0.2 / h[i], Math.min(0.2 / h[i], bend));
      }
    }
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y]; x <= row.hi[y]; x++) {
        const i = w.at(x, y), d = h[i];
        if (!ok(i)) { next[i] = 0; continue; }
        const speed = Math.hypot(hu[i], hv[i]) / d, drag = (Math.sqrt(g) * manning) / Math.cbrt(Math.sqrt(d)); // √g / C
        const alpha = Math.min(0.45, drag / KARMAN), target = d * speed * curve[i];
        // 隣から流れ込む分
        const e = Math.max(0, fx[i - 1]), o = Math.max(0, -fx[i]), b = Math.max(0, fy[i - s]), t = Math.max(0, -fy[i]), all = (e + o + b + t) / dx;
        let v = (swirl[i] * d + (e * (L || x > 0 ? swirl[i - 1] : swirl[i]) + o * swirl[i + 1] + b * swirl[i - s] + t * swirl[i + s]) / dx) / (d + all);
        const lag = ((1 - 2 * alpha) * d) / (2 * KARMAN ** 2 * alpha), rate = (dt * speed) / lag;
        v = (v + rate * target) / (1 + rate);
        next[i] = v;
      }
    }
    [this.swirl, this.next] = [next, swirl];
  }

  /** 川底を転がる砂利。time は早回し後の秒 */
  roll(time) {
    const { water: w, grain, swirl, qx, qy, pull, speed: wave, ax, ay, theta, change, solid, rock, repose, sideways } = this;
    const { h, hu, hv, z, nx, ny, dx, stride: s, manning, row } = w, unit = QUARTZ * g * grain, L = this.loop;
    if (L) { w.wrap(z, w.drop); w.wrap(h); w.wrap(hu); w.wrap(hv); }
    const ok = (i) => h[i] > SHALLOW;
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y]; x <= row.hi[y]; x++) {
        const i = w.at(x, y), d = h[i];
        qx[i] = qy[i] = pull[i] = wave[i] = theta[i] = 0;
        if (!ok(i)) continue;
        const u = hu[i] / d, v = hv[i] / d, speed = Math.hypot(u, v);
        if (speed < 1e-3) continue;
        const drag = (g * manning ** 2) / Math.cbrt(d), stress = drag * speed * speed;
        const T = (theta[i] = stress / unit);
        // 底の流れの向き。曲がりの内側へ寄る
        const A = (2 / KARMAN ** 2) * (1 - Math.min(0.45, Math.sqrt(drag) / KARMAN)), lean = A * swirl[i];
        let a = u - (lean * v) / speed, b = v + (lean * u) / speed;
        const m = Math.hypot(a, b);
        a /= m; b /= m;
        // 川底の傾き。乾いた隣（岸）は数えない
        const tilt = (step, low, high) => {
          const p = low && ok(i - step) ? i - step : i, q = high && ok(i + step) ? i + step : i;
          return p === q ? 0 : (z[q] - z[p]) / (((q - p) / step) * dx);
        };
        const sx = tilt(1, L || x > 0, L || x < nx - 1), sy = tilt(s, y > 0, y < ny - 1), s2 = sx * sx + sy * sy, up = a * sx + b * sy;
        // 動き出す限界。流れの力と、重力の斜面に沿う分の合計が、摩擦を超えたら動く
        const inside = up * up + repose * repose - s2;
        const ease = inside > 0 ? Math.max(0.05, (up + Math.sqrt(inside)) / repose / Math.sqrt(1 + s2)) : 0.05;
        const limit = CRITICAL * ease;
        const q = bedload(stress, grain, QUARTZ, limit);
        if (q === 0) continue;
        qx[i] = q * a; qy[i] = q * b; ax[i] = a; ay[i] = b;
        // 起伏が伝わる速さ。流速が1%増えると運べる量が何%増えるか（3 θ/(θ−限界)）から決まる
        const froude = (speed * speed) / (g * d);
        wave[i] = (q * 3 * T) / (T - limit) / d / Math.max(0.3, Math.abs(1 - froude));
        pull[i] = q / (sideways * Math.sqrt(T / limit)); // 流れに直交する傾きに引かれる強さ
      }
    }
    change.fill(0);
    if (L) for (const a of [qx, qy, pull, wave, ax, ay, theta, this.firm]) w.wrap(a);
    const f = time / dx / solid;
    // マスの境目を通る量は、砂利の来る側のマスで決める
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y]; x <= row.hi[y]; x++) {
        const i = w.at(x, y);
        if (L || x < nx - 1) this.meet(i, i + 1, qx, ax, ay, s, f);
        if (y < ny - 1) this.meet(i, i + s, qy, ay, ax, 1, f);
      }
    }
    if (L) this.join();
    else this.ends(time);
    let most = 0;
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y]; x <= row.hi[y]; x++) {
        const i = w.at(x, y), c = change[i];
        if (c === 0) continue;
        z[i] += c;
        if (z[i] < rock[i]) { this.out -= (rock[i] - z[i]) * dx * dx; z[i] = rock[i]; }
        if (Math.abs(c) > most) most = Math.abs(c);
      }
    }
    this.jump = most; // 1回でいちばん大きい変化（m）。早回しが大きすぎないかを見る
  }

  /** 右端から出た砂利を、つながっている左端へ渡す */
  join() {
    const { water: w, change } = this;
    for (let y = 0; y < w.ny; y++) { const g0 = w.at(w.nx, y), v = change[g0]; change[w.at(0, y)] += v; change[g0] = 0; this.out += v * w.dx ** 2; }
  }

  /** 上流端から砂利を送り、下流端から出す */
  ends(time) {
    const { water: w, change, qx, solid } = this, { h, hu, nx, ny, dx } = w;
    let wet = 0;
    for (let y = 0; y < ny; y++) {
      const i = w.at(nx - 1, y), o = w.at(0, y), v = (Math.max(0, qx[i]) * time) / dx / solid;
      change[i] -= v; this.out += v * dx * dx;
      if (h[o] > SHALLOW) wet += Math.max(0, hu[o]);
    }
    if (wet === 0) return;
    const come = (this.feed * time) / solid;
    for (let y = 0; y < ny; y++) { const o = w.at(0, y); if (h[o] > SHALLOW) change[o] += (come * Math.max(0, hu[o])) / wet / dx / dx; }
    this.fed += come;
  }

  meet(i, j, q, n, t, side, f) {
    const { h } = this.water, a = h[i] > SHALLOW, b = h[j] > SHALLOW;
    if (a && b) this.pass(i, j, q, n, t, side, f);
    else if (a) this.scour(j, i, t, f);
    else if (b) this.scour(i, j, t, f);
  }

  /**
   * 乾いた岸 bank の足元を、隣の流れ i が削る。岸の面はマスより細かいので、砂利が止まれる限界の傾きの面とみなし、
   * 川底と同じ「傾きに引かれる」法則を当てはめる。面が受ける力は川底の 3/4（Lane, 1955）
   */
  scour(bank, i, t, f) {
    const { water: { z, dx }, theta, firm, tough, grain, sideways, repose, change, rock } = this;
    const force = 0.75 * theta[i];
    if (force <= CRITICAL || z[bank] <= z[i]) return;
    const limit = CRITICAL * (1 + firm[bank] * (tough - 1));
    const q = bedload(force * QUARTZ * g * grain, grain, QUARTZ, limit);
    if (q === 0) return;
    const v = (q * t[i] * t[i] * repose) / (sideways * Math.sqrt(force / limit));
    const m = Math.min(v * f, 0.25 * (z[bank] - z[i]), z[bank] - rock[bank]);
    change[bank] -= m; change[i] += m;
    this.toppled += m * dx * dx;
  }

  /** 隣り合うマス i から j へ砂利を渡す。n は境目に直交する向き、t は沿う向きの、底の流れの成分。side は t の向きの隣 */
  pass(i, j, q, n, t, side, f) { // 0.2 / f などの上限は、1回で均しすぎて振動しないため
    const { water: { z, h, dx }, pull, speed } = this;
    let v = 0.5 * (q[i] + q[j]);
    // 川底の起伏は、伝わる速さに応じて流れの向きに運ばれる。その分のなめらかさがないと、1マスおきの偽の起伏が育つ
    const wave = Math.max(speed[i] * Math.abs(n[i]), speed[j] * Math.abs(n[j]));
    if (wave > 0) {
      const step = j - i, drop = z[i] - z[j];
      const before = h[i - step] > SHALLOW ? z[i - step] - z[i] : drop, after = h[j + step] > SHALLOW ? z[j] - z[j + step] : drop;
      v += Math.min(0.5 * wave, 0.2 / f) * (drop - 0.5 * (minmod(before, drop) + minmod(drop, after)));
    }
    // 横の傾きに引かれる分は、境目の両側の高さの差で決める（1マスおきの偽の筋が育たない）
    for (const k of [i, j]) {
      if (pull[k] === 0) continue;
      const a = h[k + side] > SHALLOW ? k + side : k, b = h[k - side] > SHALLOW ? k - side : k;
      const across = (z[j] - z[i]) / dx, along = a === b ? 0 : (z[a] - z[b]) / (((a - b) / side) * dx);
      v -= Math.min(0.5 * pull[k], (0.1 * dx) / f) * (t[k] * t[k] * across - n[k] * t[k] * along);
    }
    if (v === 0) return;
    const from = v > 0 ? i : j;
    // 岩の上に残っている砂利より多くは運べない
    const most = 0.25 * Math.max(0, this.water.z[from] - this.rock[from]), m = Math.sign(v) * Math.min(Math.abs(v) * f, most);
    this.change[i] -= m; this.change[j] += m;
  }

  /** 支えられる高さと傾きを超えた岸を崩す */
  topple() {
    const { water: w, firm, repose, stand, rock, loop } = this, { z, h, nx, ny, dx } = w;
    const flip = (this.rounds >> 2) & 1;
    for (let c = 0; c < ny; c++) {
      const y = flip ? ny - 1 - c : c;
      for (let e = 0; e < nx; e++) {
        const x = flip ? nx - 1 - e : e, i = w.at(x, y);
        let over = 0, to = -1, fall = 0;
        for (let d = 0; d < 8; d++) {
          const a = x + (d === 0 || d === 4 || d === 5 ? 1 : d === 1 || d === 6 || d === 7 ? -1 : 0), b = y + (d === 2 || d === 4 || d === 6 ? 1 : d === 3 || d === 5 || d === 7 ? -1 : 0);
          if (b < 0 || b >= ny || (!loop && (a < 0 || a >= nx))) continue;
          const j = w.at((a + nx) % nx, b), drop = z[i] - z[j] + (a < 0 ? -w.drop : a >= nx ? w.drop : 0), far = d < 4 ? dx : dx * Math.SQRT2;
          const e2 = drop - repose * far - firm[i] * stand;
          if (e2 > over) { over = e2; to = j; fall = drop - repose * far; }
        }
        if (to < 0) continue;
        // 固まった土は、支えを失うと一気に崩れて、砂利の傾きまで緩む
        const v = Math.min(z[i] - rock[i], 0.5 * fall);
        if (v <= 0) continue;
        z[i] -= v; z[to] += v;
        firm[i] = 0; firm[to] = 0;
        if (h[i] <= SHALLOW) this.toppled += v * dx * dx;
      }
    }
  }

  /** 乾いた所では草木が育って土が固まり、砂利が動く所では根が流される */
  root(time) {
    const { water: w, firm, theta, growth } = this, { h, nx, ny } = w;
    for (let y = 0; y < ny; y++) {
      for (let i = w.at(0, y), end = i + nx; i < end; i++) {
        if (h[i] > SHALLOW) { if (theta[i] > CRITICAL) firm[i] = 0; } else if (firm[i] < 1) firm[i] = Math.min(1, firm[i] + time / growth);
      }
    }
  }

  /** 早回し後の経過時間（秒） */
  get age() { return this.water.time * this.haste; }

  /** 地面の土砂の体積（m³、隙間を含む） */
  volume() {
    const { water: w } = this;
    let sum = 0;
    for (let y = 0; y < w.ny; y++) for (let x = 0; x < w.nx; x++) sum += w.z[w.at(x, y)];
    return sum * w.dx ** 2;
  }

  /** 流れの幅（m）。砂利が動く深さの水がある幅を、川の長さ方向に平均する */
  width(from = 0, to = this.water.nx) {
    const { water: w } = this;
    let n = 0;
    for (let x = from; x < to; x++) for (let y = 0; y < w.ny; y++) if (w.h[w.at(x, y)] > SHALLOW) n++;
    return (n * w.dx) / (to - from);
  }
}

/** 実際の砂利の川の、満水時の幅・深さ・勾配（Parker et al., 2007 の回帰式）。flow は m³/s */
export function gravelRiver(flow, grain) {
  const q = flow / (Math.sqrt(g * grain) * grain ** 2), scale = flow ** 0.4 / g ** 0.2;
  return { width: 4.63 * q ** 0.0667 * scale, depth: 0.382 * scale, slope: 0.101 * q ** -0.344 };
}
