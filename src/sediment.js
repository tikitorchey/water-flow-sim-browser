// 土砂の計算。Water と組み合わせて使う。単位は SI、土砂の量は「隙間を除いた体積」で数える。
//
// 書いてある法則
//   1. 土砂は増えも減りもしない（粒の大きさごとに）。
//   2. 水は、流れの強さで決まる量まで土砂を運べる。足りなければ川底から巻き上げ、多すぎれば積もらせる。
//   3. 粒は、水中を沈む速さでしか川底に戻れない。だから泥は遠くまで流れ、砂利はすぐに止まる。
//   4. 転がる粒は重力に引かれる。下り坂では動きやすく、横に傾いた所では低い方へ寄る。急すぎる堆積物は崩れる。
// 「扇状地」「三角州」「粒の選り分け」という処理はない。
//
// 使っている実験式
//   転がる土砂（掃流砂）: Wong & Parker (2006)      q* = 3.97 (τ* − 0.0495)^1.5
//   坂での補正          : 斜面に沿う重力のぶん、動き出す力は (1 − S/tanφ) 倍に下がり（Chiew & Parker, 1994）、
//                         運ばれる量は 1/(1 − S/tanφ) 倍に増える（Bagnold, 1966）。S は流れの向きの川底の勾配
//   浮く土砂（浮遊砂）  : Garcia & Parker (1991)     川底近くの濃度。鉛直分布は Rouse の式
//   沈む速さ            : Ferguson & Church (2004)

import { DRY, GRAVITY as g, VISCOSITY as NU } from './water.js';

/** 石英の粒の、水中での比重（2.65 − 1） */
export const QUARTZ = 1.65;
export const CRITICAL = 0.0495; // 粒が動き出すシールズ数
const KARMAN = 0.41;
const minmod = (a, b) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

/** 粒が静かな水の中を沈む速さ（m/s） */
export function fallSpeed(d, excess = QUARTZ) {
  return (excess * g * d * d) / (18 * NU + Math.sqrt(0.75 * excess * g * d ** 3));
}

/** 坂で粒を引き止める力が、平らな所の何倍か。slope は流れの向きの下り勾配（上りは負）。安息角の手前で下限を置く */
/**
 * 流れの向きの川底の落差（正の向きへ下がる量）。上流側と下流側のうち緩い方。くぼみの底では、流れ出る先へ登る落差（負）
 * up は負の向きの隣との落差、down は正の向きの隣との落差、flow はその軸の流量
 */
function climb(up, down, flow) {
  // くぼみ: 負の向きの隣が高く（up > 0）、正の向きの隣も高い（down < 0）
  if (up > 0 && down < 0) return flow > 0 ? down : flow < 0 ? up : 0;
  return minmod(up, down);
}

export const grip = (slope, repose) => Math.max(0.1, 1 - slope / repose);

/** 川底を転がる土砂の量（m²/s）。stress は摩擦速度の2乗（m²/s²）、hold は grip の値 */
export function bedload(stress, d, excess = QUARTZ, critical = CRITICAL, hold = 1) {
  const over = stress / (excess * g * d) - critical * hold;
  return over > 0 ? (3.97 * over * Math.sqrt(over) * Math.sqrt(excess * g * d) * d) / hold : 0;
}

// 川底近く（水深の5%の高さ）の濃度を1としたときの、水深方向の平均濃度。Rouse 数 P の表
const ROUSE_STEP = 0.05;
const ROUSE = Float64Array.from({ length: 121 }, (_, j) => {
  let sum = 0;
  const n = 400;
  for (let k = 0; k < n; k++) {
    const z = 0.05 + (0.95 * (k + 0.5)) / n;
    sum += (((1 - z) / z) * (0.05 / 0.95)) ** (j * ROUSE_STEP);
  }
  return (0.95 * sum) / n;
});

/** 水に浮いて運ばれる土砂の、つり合いの濃度（体積比、水深平均） */
export function suspended(stress, speed, reynolds, blend = 1) {
  if (stress <= 0) return 0;
  const shear = Math.sqrt(stress), p = speed / (KARMAN * shear) / ROUSE_STEP;
  if (p >= 120) return 0;
  const z = ((blend * shear) / speed) * reynolds, a = 1.3e-7 * z * z * z * z * z;
  const j = p | 0, share = ROUSE[j] + (ROUSE[j + 1] - ROUSE[j]) * (p - j);
  return (a / (1 + a / 0.3)) * share;
}

export class Sediment {
  /**
   * @param {import('./water.js').Water} water
   * @param {object} o
   * @param {{size:number, excess?:number}[]} o.grains 粒の種類。size は直径（m）
   * @param {ArrayLike<number>} o.rock 削れない岩盤の高さ（m）。長さ nx*ny
   * @param {number} [o.porosity] 堆積物の隙間の割合
   * @param {number} [o.mixing] 流れが川底をかき混ぜる厚さ（m）。この中の粒だけが動ける
   * @param {number} [o.haste] 地形変化の早回し。水が1秒流れる間に、川底は haste 秒ぶん変わる
   * @param {number} [o.repose] 堆積物が崩れずにいられる勾配
   * @param {number} [o.densest] 土砂の濃さの上限（体積比）。これを超える流れは土石流で、この式の対象外
   */
  constructor(water, { grains, rock, porosity = 0.35, mixing = 0.2, haste = 1, repose = 0.6, densest = 0.4 }) {
    Object.assign(this, { water, porosity, haste, repose, densest });
    this.solid = 1 - porosity;
    this.layer = mixing * this.solid;
    this.grains = grains.map(({ size, excess = QUARTZ }) => ({
      size, excess, fall: fallSpeed(size, excess), phi: Math.log2(size),
      reynolds: (Math.sqrt(excess * g * size) * size / NU) ** 0.6,
      // 混ざった粒での補正。平均の粒径（φ）を m とすると、限界は hide × 2^(0.9 m)、浮きやすさは lift × 2^(−0.2 m) に比例する
      hide: CRITICAL * size ** -0.9, lift: size ** 0.2,
    }));
    // どの粒も、転がりも浮きもしない弱さ
    this.idle = Math.min(...this.grains.map((G) => (0.02 * G.fall) ** 2));
    const make = () => grains.map(() => new Float64Array(water.size));
    this.top = make(); // かき混ぜられる層にある量（m）
    this.deep = make(); // その下に埋まっている量（m）
    this.load = make(); // 水の中にある量（m）
    this.feed = make(); // 上流から供給される速さ（m/s）
    this.next = make();
    this.rock = new Float64Array(water.size);
    for (let y = 0; y < water.ny; y++) for (let x = 0; x < water.nx; x++) this.rock[water.at(x, y)] = rock[y * water.nx + x];
    this.rolling = new Float64Array(water.size); // 横に寄る強さ
    this.pull = new Float64Array(water.size); // 川底を引きずる力（摩擦速度の2乗、m²/s²）
    this.wave = new Float64Array(water.size); // 川底の起伏が伝わる速さ（m/s、早回し後）
    // 水深を平均した流れには表れない、川底を引きずる力の上乗せ（m²/s²）。滝つぼに突っ込む水が底の粒を巻き上げる分など（falls.js）
    this.boost = new Float64Array(water.size);
    // 流れを代表する流量（m²/s）。マスの流量が、両側の境目を通った流量のどちらよりも大きいときは、境目の大きい方に抑える。
    // 深いくぼみでは、水の計算のマスの流量が、出入りする水と無関係に大きくなることがある（段差での圧力の扱いによる）
    this.qx = new Float64Array(water.size);
    this.qy = new Float64Array(water.size);
    this.before = new Float64Array(water.size); // 前に土砂を動かしたときの水深
    // 岩の上、堆積物の下にある、土砂の計算が動かさない物の厚さ（m）。大岩（boulders.js）が使う。null なら何もない
    this.under = null;
    this.pending = this.held = this.rounds = 0;
    this.hooks = []; // 土砂を動かすたびに呼ぶ関数。引数はまとめて進めた水の時間（秒）
    this.taken = grains.map(() => 0); // 縁から出た量（m³、早回し後）
    this.given = grains.map(() => 0); // 供給した量（m³、早回し後）
  }

  /**
   * 流れ出る縁の高さを今の川底に決める。それより上に積もった土砂は、域外へ出たものとして数える。
   * 川の下流端の水位（侵食基準面）にあたる。
   */
  fixOutlets() {
    const { water: w } = this, { nx, ny, edges } = w;
    this.outlets = new Map();
    const add = (edge, x, y) => { if (edge.type === 'open') this.outlets.set(w.at(x, y), w.z[w.at(x, y)]); };
    for (let y = 0; y < ny; y++) { add(edges.west, 0, y); add(edges.east, nx - 1, y); }
    for (let x = 0; x < nx; x++) { add(edges.north, x, 0); add(edges.south, x, ny - 1); }
  }

  drain() {
    const { top, deep, taken, rock } = this, { z, dx } = this.water;
    for (const [i, level] of this.outlets) {
      const extra = z[i] - level, all = this.loose(i);
      if (extra <= 0 || all <= 0) continue;
      const share = Math.min(1, extra / all);
      for (let k = 0; k < top.length; k++) {
        taken[k] += (top[k][i] + deep[k][i]) * share * dx * dx;
        top[k][i] *= 1 - share; deep[k][i] *= 1 - share;
      }
      this.settle(i);
    }
  }

  /** 堆積物を置く。thickness(x, y) は隙間を含む厚さ（m）、mix は粒ごとの割合 */
  cover(thickness, mix) {
    const { water: w } = this;
    for (let y = 0; y < w.ny; y++) {
      for (let x = 0; x < w.nx; x++) {
        const i = w.at(x, y), v = Math.max(0, thickness(x, y)) * this.solid;
        mix.forEach((m, k) => { this.deep[k][i] += v * m; });
        this.settle(i);
      }
    }
  }

  /** list: [{x, y, rates}] rates は粒ごとの供給量（m³/秒） */
  setFeed(list) {
    for (const f of this.feed) f.fill(0);
    const area = this.water.dx ** 2;
    for (const { x, y, rates } of list) rates.forEach((r, k) => { this.feed[k][this.water.at(x, y)] += r / area; });
  }

  /** かき混ぜられる層の厚さを保ち、川底の高さを更新する */
  settle(i) {
    const { top, deep, layer } = this, n = top.length;
    let a = 0, b = 0;
    for (let k = 0; k < n; k++) { a += top[k][i]; b += deep[k][i]; }
    if (a > layer) {
      const f = (a - layer) / a;
      for (let k = 0; k < n; k++) { const v = top[k][i] * f; top[k][i] -= v; deep[k][i] += v; }
    } else if (b > 0) {
      const f = Math.min(1, (layer - a) / b);
      for (let k = 0; k < n; k++) { const v = deep[k][i] * f; deep[k][i] -= v; top[k][i] += v; }
    }
    this.water.z[i] = this.under ? this.rock[i] + this.under[i] + (a + b) / this.solid : this.rock[i] + (a + b) / this.solid;
  }

  /** マス i の堆積物の厚さ（m）。大岩の厚さは含めない */
  loose(i) { return this.under ? this.water.z[i] - this.rock[i] - this.under[i] : this.water.z[i] - this.rock[i]; }

  step(limit) {
    if (!this.outlets) this.fixOutlets();
    // 深い湖では、波に合わせた水の刻みが流れよりずっと細かい。水を何回か進め、
    // どこかのマスの水が3割ほど入れ替わったら、土砂をまとめて1回進める
    if (this.pending === 0) this.before.set(this.water.h);
    const dt = this.water.step(limit);
    this.pending += dt;
    if (++this.held < 12 && this.turnover() < 0.3) return dt;
    this.carry(this.pending);
    this.exchange(this.pending);
    this.roll(this.pending);
    // ほかの計算（岩が削れる計算など）を、土砂を動かしたのと同じ間隔で進める
    for (const f of this.hooks) f(this.pending);
    if (++this.rounds % 8 === 0) this.slump((this.rounds / 8) & 1);
    this.drain();
    this.pending = this.held = 0;
    this.water.fx.fill(0); this.water.fy.fill(0);
    return dt;
  }

  /** 前に土砂を動かしてから、いちばん多く水が入れ替わったマスでの、出た水の割合 */
  turnover() {
    const { water: w, before } = this, { fx, fy, stride: s, row } = w;
    let most = 0;
    for (let y = 0; y < w.ny; y++) {
      for (let i = w.at(row.lo[y], y), end = w.at(row.hi[y], y); i <= end; i++) {
        if (before[i] < 1e-3) continue; // 薄い膜は carry の側で量を抑える
        const out = Math.max(0, fx[i]) + Math.max(0, -fx[i - 1]) + Math.max(0, fy[i]) + Math.max(0, -fy[i - s]);
        if (out > most * before[i]) most = out / before[i];
      }
    }
    return most / w.dx;
  }

  /** 水が動いた分だけ、水中の土砂を隣へ運ぶ */
  carry(dt) {
    const { water: w, load, next, feed, haste } = this, { nx, ny, stride: s, fx, fy, row } = w, h0 = this.before;
    const f = 1 / w.dx, area = w.dx ** 2 * haste, n = load.length;
    for (let k = 0; k < n; k++) next[k].set(load[k]);
    for (let y = 0; y < ny; y++) {
      for (let i = w.at(row.lo[y], y), x = row.lo[y], end = row.hi[y]; x <= end; i++, x++) {
        const e = Math.max(0, fx[i]), o = Math.max(0, -fx[i - 1]), b = Math.max(0, fy[i]), t = Math.max(0, -fy[i - s]);
        const out = (e + o + b + t) * f;
        for (let k = 0; k < n; k++) {
          const add = feed[k][i] * dt;
          if (add > 0) { next[k][i] += add; this.given[k] += add * area; }
          const c = load[k][i];
          if (c === 0 || out === 0) continue;
          const v = c / Math.max(h0[i], out) * f, m = next[k];
          m[i] -= v * (e + o + b + t);
          if (x < nx - 1) m[i + 1] += v * e; else this.taken[k] += v * e * area;
          if (x > 0) m[i - 1] += v * o; else this.taken[k] += v * o * area;
          if (y < ny - 1) m[i + s] += v * b; else this.taken[k] += v * b * area;
          if (y > 0) m[i - s] += v * t; else this.taken[k] += v * t * area;
        }
      }
    }
    [this.load, this.next] = [next, load];
  }

  /** 川底との出し入れ */
  exchange(dt) {
    const { water: w, load, top, grains, layer, haste, densest, repose, rolling, pull, wave, solid } = this;
    const { h, hu, hv, z, row, fx, fy, stride: s } = w;
    const n = grains.length, target = new Float64Array(n), unit = new Float64Array(n), rough = g * w.manning ** 2, thick = 3 * w.viscosity;
    pull.fill(0);
    const qx = this.qx, qy = this.qy;
    qx.fill(0); qy.fill(0);
    for (let y = 0; y < w.ny; y++) {
      for (let i = w.at(row.lo[y], y), end = w.at(row.hi[y], y); i <= end; i++) {
        const d = h[i];
        if (d <= DRY) continue;
        const sideX = Math.max(Math.abs(fx[i - 1]), Math.abs(fx[i])) / dt, sideY = Math.max(Math.abs(fy[i - s]), Math.abs(fy[i])) / dt;
        qx[i] = Math.sign(hu[i]) * Math.min(Math.abs(hu[i]), sideX);
        qy[i] = Math.sign(hv[i]) * Math.min(Math.abs(hv[i]), sideY);
        const q2 = qx[i] ** 2 + qy[i] ** 2;
        pull[i] = (thick * Math.sqrt(q2) + (rough * q2) / Math.cbrt(d)) / (d * d);
      }
    }
    for (let y = 0; y < w.ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y), end = w.at(row.hi[y], y); i <= end; i++, x++) {
        const d = h[i];
        rolling[i] = wave[i] = 0;
        let have = 0, any = 0;
        for (let k = 0; k < n; k++) { have += top[k][i]; any += load[k][i]; }
        if (any === 0 && (have === 0 || d <= DRY)) continue;
        if (d <= DRY) { // 水がなくなった所では、すべて積もる
          for (let k = 0; k < n; k++) { top[k][i] += load[k][i] * haste; load[k][i] = 0; }
          this.settle(i);
          continue;
        }
        // 運べる量は、マスの中央と流れ出る先との平均の力で決める。
        // 片側だけを見ると、流れが波より速い所で川底に偽の起伏が育つ
        const e = Math.max(0, fx[i]), o = Math.max(0, -fx[i - 1]), b = Math.max(0, fy[i]), t = Math.max(0, -fy[i - s]), out = e + o + b + t;
        const own = pull[i];
        let stress = own;
        if (out > 0) {
          stress = 0.5 * (own + (e * (h[i + 1] > DRY ? pull[i + 1] : own) + o * (h[i - 1] > DRY ? pull[i - 1] : own)
            + b * (h[i + s] > DRY ? pull[i + s] : own) + t * (h[i - s] > DRY ? pull[i - s] : own)) / out);
        }
        stress += this.boost[i];
        const flow = Math.sqrt(qx[i] ** 2 + qy[i] ** 2);
        let gain = 0; // 流速が1%増えると、運べる量が何%増えるか × 運べる量
        let sum = 0;
        target.fill(0);
        unit.fill(0);
        if (flow > 0 && stress > this.idle) {
          // 混ざった粒では、大きい粒は飛び出て動きやすく、小さい粒は陰に隠れて動きにくい。
          // 川底に何もなければ、水の中の粒の割合で代える（これから積もる粒）
          const mixOf = have > 0 ? top : load, all = have > 0 ? have : any;
          let mean = 0, spread = 0;
          if (n > 1) {
            for (let k = 0; k < n; k++) mean += mixOf[k][i] * grains[k].phi;
            mean /= all;
            for (let k = 0; k < n; k++) spread += mixOf[k][i] * (grains[k].phi - mean) ** 2;
            spread = Math.sqrt(spread / all);
          }
          const e1 = n > 1 ? Math.exp(0.1 * Math.LN2 * mean) : 1, e2 = e1 * e1, e8 = e2 * e2 * e2 * e2;
          // 流れの向きの川底の勾配。上流側と下流側の落差のうち緩い方を使う（段差の縁を、坂と見誤らないため）
          // ただし、上流側も下流側も高いくぼみ（滝つぼなど）では、流れ出る先へ登る坂を使う。粒はその坂を登らないと出られない
          const fallX = x > 0 && x < w.nx - 1 ? climb(z[i - 1] - z[i], z[i] - z[i + 1], hu[i]) : 0;
          const fallY = y > 0 && y < w.ny - 1 ? climb(z[i - s] - z[i], z[i] - z[i + s], hv[i]) : 0;
          const hold = grip((qx[i] * fallX + qy[i] * fallY) / flow / w.dx, repose);
          const blend = Math.max(0.1, 1 - 0.288 * spread), cover = Math.max(have, layer);
          for (let k = 0; k < n; k++) {
            const share = top[k][i] / cover, G = grains[k];
            const critical = n > 1 ? G.hide * e8 * e1 : CRITICAL;
            const full = bedload(stress, G.size, G.excess, critical, hold), lifted = suspended(stress, G.fall, n > 1 ? G.reynolds * G.lift / e2 : G.reynolds, blend);
            // 川底がかき混ぜる層を満たしていないとき、運べる量は川底の量に比例する。その比例の係数（陰的に解くのに使う）
            if (have < layer) unit[k] = (full / flow + lifted) / layer;
            if (share <= 0) continue;
            const roll = share * full;
            if (roll > 0) rolling[i] += roll * Math.sqrt((critical * G.excess * g * G.size) / stress);
            const float = share * lifted;
            const shields = stress / (G.excess * g * G.size);
            if (roll > 0) gain += (3 * roll * shields) / (shields - critical * hold);
            gain += 6 * float * flow;
            target[k] = roll / flow + float;
            sum += target[k];
          }
        }
        const thin = sum > densest ? densest / sum : 1;
        if (gain > 0) {
          const push = (gain * thin * haste) / solid, speed = flow / d;
          wave[i] = Math.min(push / d / Math.max(1e-6, Math.abs(1 - (speed * speed) / (g * d))), Math.sqrt((g * push) / speed));
        }
        for (let k = 0; k < n; k++) {
          const c = load[k][i], a = (grains[k].fall * dt) / d;
          // つり合いの量へ、沈む速さに応じて近づく（陰的に解く）。川底が薄いときは、運べる量が
          // 積もった量で変わることも陰的に含める。含めないと、積もっては全部はがれる、を繰り返す
          const down = Math.max((a * (c - target[k] * thin * d)) / (1 + a + a * unit[k] * thin * d * haste), -top[k][i] / haste);
          load[k][i] = c - down;
          top[k][i] = Math.max(0, top[k][i] + down * haste);
        }
        this.settle(i);
      }
    }
  }

  /**
   * 転がる粒が、流れを横切る向きの傾きに沿って低い方へ寄る。
   * あわせて、マスの大きさより細かい段差だけをならす（なめらかな傾きには働かない）。
   */
  roll(dt) {
    const { water: w, rolling, wave, top, haste, solid, layer, repose } = this, { hu, hv, z, row, stride, nx, ny } = w;
    const f = (dt * haste) / w.dx ** 2 / repose, r = (0.5 * dt * solid) / w.dx, most = 0.2 * solid;
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
        for (let d = 0; d < 2; d++) {
          if (d ? y === ny - 1 : x === nx - 1) continue;
          const step = d ? stride : 1, j = i + step, strength = 0.5 * (rolling[i] + rolling[j]), speed = Math.max(wave[i], wave[j]);
          if (strength === 0 && speed === 0) continue;
          const drop = z[i] - z[j];
          const wet = rolling[i] > rolling[j] ? i : j, a = hu[wet], b = hv[wet], q2 = a * a + b * b;
          const across = q2 > 0 ? 1 - (d ? b * b : a * a) / q2 : 0;
          const before = (d ? y : x) > 0 ? z[i - step] - z[i] : drop, after = (d ? y < ny - 2 : x < nx - 2) ? z[j] - z[j + step] : drop;
          const jump = drop - 0.5 * (minmod(before, drop) + minmod(drop, after));
          const v = Math.min(f * strength * across, most) * drop + Math.min(r * speed, most) * jump;
          if (v === 0) continue;
          const from = v > 0 ? i : j, to = v > 0 ? j : i;
          let have = 0;
          for (let k = 0; k < top.length; k++) have += top[k][from];
          if (have <= 0) continue;
          const share = Math.min(0.25, (Math.abs(v) * Math.min(1, have / layer)) / have);
          for (let k = 0; k < top.length; k++) { const t = top[k], m = t[from] * share; t[from] -= m; t[to] += m; }
          this.settle(from); this.settle(to);
        }
      }
    }
  }

  /** 安息角より急な堆積物を崩す */
  slump(back) {
    const { water: w, top, deep, rock, repose, solid } = this, { z, nx, ny, stride: s, dx } = w;
    const near = [1, -1, s, -s, s + 1, s - 1, 1 - s, -1 - s];
    for (let a = 1; a < ny - 1; a++) {
      const y = back ? ny - 1 - a : a;
      for (let e = 1; e < nx - 1; e++) {
        const i = w.at(back ? nx - 1 - e : e, y);
        if (this.loose(i) < 1e-9) continue;
        let steep = repose, to = -1, far = 1;
        for (let d = 0; d < 8; d++) {
          const len = d < 4 ? dx : dx * Math.SQRT2, slope = (z[i] - z[i + near[d]]) / len;
          if (slope > steep) { steep = slope; to = i + near[d]; far = len; }
        }
        if (to < 0) continue;
        const all = this.loose(i) * solid, share = Math.min(1, (0.3 * (steep - repose) * far * solid) / all);
        for (let k = 0; k < top.length; k++) {
          const m = top[k][i] * share, q = deep[k][i] * share;
          top[k][i] -= m; deep[k][i] -= q; top[k][to] += m + q;
        }
        this.settle(i); this.settle(to);
      }
    }
  }

  /** 早回し後の経過時間（秒） */
  get age() { return this.water.time * this.haste; }

  /** (x, y) の堆積物の厚さと、表面の粒の割合 */
  sample(x, y) {
    const i = this.water.at(x, y), parts = this.top.map((t) => t[i]), sum = parts.reduce((a, b) => a + b, 0);
    return { thickness: this.loose(i), mix: parts.map((p) => (sum > 0 ? p / sum : 0)) };
  }

  /** 粒ごとの収支（m³）。{bed 川底, water 水中, out 流出, fed 供給} */
  ledger() {
    const { water: w } = this, area = w.dx ** 2;
    return this.grains.map((_, k) => {
      let bed = 0, water = 0;
      for (let y = 0; y < w.ny; y++) {
        for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) { bed += this.top[k][i] + this.deep[k][i]; water += this.load[k][i]; }
      }
      return { bed: bed * area, water: water * area * this.haste, out: this.taken[k], fed: this.given[k] };
    });
  }
}
