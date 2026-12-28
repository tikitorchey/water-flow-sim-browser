// 滝と滝つぼの計算。水・土砂・岩をつないだ計算（sediment.js と bedrock.js）に重ねて使う。単位は SI。
//
// 水深を平均した水の計算（water.js）は、宙に飛ぶ水を表せない。そこで、マスの境目で水が宙に飛ぶ所を見つけ、
// 落ちた水が滝つぼの底に届く勢いだけを、小さな地形の計算（axiflow.js、grinding.js）で確かめた法則から求める。
//
// 書いてある法則
//   1. 上のマスの川底が、下のマスの水面より高いとき、水は縁から宙に飛ぶ（自由落下）。
//      下の水面の方が高ければ、段は水に沈んでいて、水は宙に飛ばない（もぐり）。
//   2. 落ちる水は、縁の流速と落差の分だけ速くなり、下の水に突っ込んでから弱まる。
//   3. 水に混じった砂利は、底に届いた水の勢いで岩をたたく。1回に欠ける量は勢い（質量 × 速さの2乗）に比例する。
//      軽い粒は水と一緒に向きを変え、底にあまり当たらない。
//   4. 突っ込む水は、底の粒を巻き上げる。底に砂利がたまると、岩は削れない。
//   5. 滝つぼは横にも広がり、滝の裏の壁をえぐる。えぐれが、上の岩がひさしとして持ちこたえられる長さを超えたら、
//      岩は板状に折れて落ちる（谷の壁と同じ式）。
// 「滝」「垂直な崖」「後退」「滝つぼの深さ」を決める処理はない。
//
// 使っている式
//   落ちる水の速さ     : V = √(縁の流速² + 2 g 落差)。水の帯の厚さ b = 流量 ÷ V
//   突っ込んだ水の弱まり: 平らな帯の噴流は、厚さの約5倍進むまで勢いを保ち、その先は √(b / 進んだ距離) に比例して弱まる
//                        （中心の速さ = 2.28 √(b/x) × V、Albertson et al., 1950）。帯の半分の幅は進んだ距離の約0.1倍で広がる
//   岩が欠ける量       : 粒の運動エネルギー × chip（rock.js。小さな地形の計算と同じ係数）
//   粒が底に当たる割合 : 粒が流れについていく時間（沈む速さ ÷ g）と、水が底で向きを変える時間（帯の半分の幅 ÷ 速さ）の比
//                        Stk から Stk / (1 + Stk)。水がクッションになる弱い衝突（粒のストークス数75未満）は削らない（grinding.js）
//   底の粒を巻き上げる力: 底に届いた速さに、水の計算と同じマニングの摩擦を当てた摩擦速度の2乗を、土砂の計算に上乗せする
//   裏のえぐれ         : 滝つぼが横に広がる速さは、底が下がる速さの0.15倍。Scheingross, Lo & Lamb (2017) の水槽実験で、
//                        滝つぼの半径と深さが育った量の比（2.7 cm ÷ 17.5 cm）
//   ひさしの折れ       : walls.js の overhang（Thorne & Tovey, 1981）と rockMass（Hoek et al., 2002）

import { chip } from './rock.js';
import { overhang, rockMass } from './walls.js';
import { DRY, GRAVITY as g } from './water.js';

const WATER = 1000, NU = 1e-6;
/** 平らな帯の噴流の弱まり方の係数（Albertson et al., 1950） */
export const DECAY = 2.28;
/** 噴流の半分の幅が、進んだ距離に対して広がる割合 */
export const SPREAD = 0.1;
/** これより弱い衝突は、水がクッションになって岩を削らない（粒のストークス数。grinding.js と同じ） */
const SOFT_HIT = 75;
/** 縁が下の水面より、これ以上高いときだけ宙に飛ぶとみなす（m） */
const LIFT = 0.01;
/** 水が宙に飛ばなくなってから、えぐれを忘れるまでの回数 */
const IDLE = 50;

/**
 * 縁から落ちる水。unit は縁 1 m あたりの流量（m²/s）、depth は縁の水深、drop は水面の落差、pool は下の水深（m）。
 * @returns {{speed:number, thick:number, path:number, floor:number, half:number, reach:number}}
 *   speed: 水に突っ込む速さ、thick: そのときの帯の厚さ、path: 底まで進む距離、floor: 底に届く速さ、
 *   half: 底での帯の半分の幅、reach: 縁から水に突っ込む所までの水平の距離（m）
 */
export function plunge(unit, depth, drop, pool) {
  const edge = unit / depth, down = Math.sqrt(2 * g * Math.max(0, drop)), speed = Math.hypot(edge, down);
  const thick = unit / speed, path = pool > DRY && down > 0 ? (pool * speed) / down : 0;
  const floor = path > 0 ? speed * Math.min(1, DECAY * Math.sqrt(thick / path)) : speed;
  return { speed, thick, path, floor, half: thick / 2 + SPREAD * path, reach: edge * Math.sqrt((2 * Math.max(0, drop)) / g) };
}

export class Falls {
  /**
   * @param {import('./bedrock.js').Bedrock} bedrock
   * @param {object} o
   * @param {number} [o.side] 滝つぼが横に広がる速さ ÷ 底が下がる速さ
   * @param {number} [o.gsi] 岩の割れ目の少なさ（0〜100）。walls.js と同じ
   * @param {number} [o.mi] Hoek–Brown の岩の種類の定数
   * @param {number} [o.weight] 岩の重さ（kN/m³）
   * @param {number[]} [o.rubble] 落ちた岩が、どの粒にどれだけなるか
   */
  constructor(bedrock, { side = 0.15, gsi = 50, mi = 10, weight = 26, rubble } = {}) {
    Object.assign(this, { bedrock, side, gsi, mi, weight });
    const s = bedrock.sediment, w = s.water, n = s.grains.length;
    this.n = n;
    this.rubble = rubble ?? s.grains.map((_, k) => [0.5, 0.3, 0.2][k] ?? 0);
    this.notch = new Float64Array(w.size); // 滝の裏の壁がえぐれた奥行き（m）
    this.eaten = new Float64Array(w.size); // 縁のマスのうち、折れて落ちた割合。1 になったら、マスを滝つぼの底まで下げる
    this.spent = new Float64Array(w.size); // 落ちた岩の体積 ÷ マスの面積（m）。マスを下げるまで、岩の高さには表さない
    this.by = new Int32Array(w.size).fill(-1); // 縁のマスから見た、滝つぼのマス
    this.drop = new Float64Array(w.size); // 縁のマスでの水面の落差（m）。描画用
    this.speed = new Float64Array(w.size); // 滝つぼのマスで、底に届く水の速さ（m/s）。描画用
    this.made = s.grains.map(() => 0); // 岩から生まれた粒（m³）
    this.away = s.grains.map(() => 0); // 落ちた岩のうち、早回しの間に川が運び去ったとみなした粒（m³）
    this.removed = 0; // 滝つぼの底で欠けた岩（m³）
    this.fallen = 0; // 板状に落ちた岩（m³）
    this.falls = 0; // 板が落ちた回数
    this.retreats = 0; // 縁のマスがまるごと崩れ、滝が1マス上流へ下がった回数
    this.capped = 0; // 1回に下げる深さの上限で抑えた回数
    this.fastest = 0; // 前の回に滝つぼの底が下がったいちばん速い速さ（m/秒、早回し前）。岩の早回しを決めるのに使う
    this.idle = new Uint16Array(w.size); // 縁のマスで、水が宙に飛ばなくなってからの回数
    this.cache = new Map();
    this.touched = [];
    this.mark = new Uint8Array(w.size);
    bedrock.parts.push(this);
    s.hooks.push((dt) => this.act(dt));
  }

  props(tensile) {
    let p = this.cache.get(tensile);
    if (!p) { p = rockMass({ tensile, gsi: this.gsi, mi: this.mi, weight: this.weight }); this.cache.set(tensile, p); }
    return p;
  }

  /** マス i の柱で、高さ lo から hi までの平均の強さ。f は強さを何に直すか */
  average(i, lo, hi, f) {
    const w = this.bedrock.sediment.water, x = (i % w.stride) - 2, y = ((i / w.stride) | 0) - 2;
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += f(this.bedrock.strength(x, y, lo + ((k + 0.5) / 4) * (hi - lo)));
    return sum / 4;
  }

  act(dt) {
    const B = this.bedrock, s = B.sediment, w = s.water, { h, z, row, dx, nx, ny, stride } = w;
    const { grains, load, boost, outlets } = s, n = this.n, area = dx * dx, fine = B.debris, rough = g * w.manning ** 2;
    const time = dt * B.haste * s.haste * B.slowed;
    boost.fill(0); this.drop.fill(0); this.speed.fill(0);
    let fastest = 0;
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
        const d = h[i];
        if (d <= DRY || outlets.has(i)) continue;
        // 縁から出ていく向きは、流れのいちばん大きな成分の向き
        const ax = s.qx[i], ay = s.qy[i], alongX = Math.abs(ax) >= Math.abs(ay), unit = alongX ? Math.abs(ax) : Math.abs(ay);
        if (unit === 0) continue;
        const a = x + (alongX ? Math.sign(ax) : 0), b = y + (alongX ? 0 : Math.sign(ay));
        if (a < 0 || a >= nx || b < 0 || b >= ny) continue;
        const j = i + (alongX ? Math.sign(ax) : Math.sign(ay) * stride), tail = z[j] + h[j];
        if (z[i] <= tail + LIFT) continue; // 段は下の水に沈んでいる
        const fall = z[i] + d - tail, jet = plunge(unit, d, fall, h[j]), v = jet.floor;
        this.drop[i] = fall;
        if (v > this.speed[j]) this.speed[j] = v;
        if (h[j] > DRY) boost[j] = Math.max(boost[j], (rough * v * v) / Math.cbrt(h[j]));
        // 縁を越える粒が、底に届いて当たる勢い（縁 1 m・1秒あたりのエネルギー、W/m）
        let power = 0;
        for (let k = 0; k < n; k++) {
          const c = load[k][i];
          if (c <= 0) continue;
          const G = grains[k], dense = (G.excess + 1) * WATER;
          if (((G.excess + 1) * v * G.size) / (9 * NU) < SOFT_HIT) continue;
          const stk = ((G.fall / g) * v) / jet.half;
          power += (c / d) * unit * (stk / (1 + stk)) * 0.5 * dense * v * v;
        }
        if (power === 0 || time === 0) continue;
        const bare = 1 - B.covered(j);
        if (bare <= 0) continue;
        // 滝つぼの底。欠けた体積を、下のマスの面に広げる
        if (!outlets.has(j)) {
          const rate = (power * chip(B.strength(a, b, s.rock[j])) * bare) / dx;
          if (rate > fastest) fastest = rate;
          let cut = rate * time;
          if (cut > B.most) { cut = B.most; this.capped++; }
          s.rock[j] -= cut;
          this.removed += cut * area;
          for (let m = 0; m < n; m++) { load[m][j] += (cut * fine[m]) / s.haste; this.made[m] += cut * fine[m] * area; }
          if (!this.mark[j]) { this.mark[j] = 1; this.touched.push(j); }
        }
        // 滝の裏の壁。水に沈んでいる高さ（滝つぼの底から下の水面まで）の岩の強さでえぐれる
        const height = s.rock[i] - s.rock[j];
        if (height <= 0) continue;
        if (this.by[i] !== j) this.reset(i, j);
        this.idle[i] = 0;
        const top = Math.min(tail, s.rock[i]), weak = this.average(i, s.rock[j], Math.max(s.rock[j], top), chip);
        // 水に突っ込む所が縁から遠いほど、滝つぼは裏の壁に届きにくい
        const near = Math.min(1, (jet.half + h[j]) / Math.max(jet.reach, 1e-9));
        this.notch[i] += (this.side * power * weak * bare * time * near) / (2 * jet.half);
        if (!this.mark[i]) { this.mark[i] = 1; this.touched.push(i); }
      }
    }
    this.fastest = time > 0 ? fastest : this.fastest;
    for (const i of this.touched) { this.mark[i] = 0; s.settle(i); }
    for (const i of this.touched) if (this.by[i] >= 0) this.topple(i);
    this.touched.length = 0;
    // 水が宙に飛ばなくなってしばらくたった縁は、えぐれを忘れ、落ちた分を岩の高さに表す
    if (time > 0) {
      for (let i = 0; i < this.by.length; i++) {
        if (this.by[i] < 0 || this.drop[i] > 0) continue;
        if (++this.idle[i] > IDLE) this.reset(i, -1);
      }
    }
  }

  /** 縁のマス i の、滝つぼの向きが変わった。落ちた分は、ここで岩の高さに表す */
  reset(i, j) {
    const s = this.bedrock.sediment;
    if (this.spent[i] > 0) { s.rock[i] -= this.spent[i]; s.settle(i); }
    this.notch[i] = this.eaten[i] = this.spent[i] = 0;
    this.by[i] = j;
  }

  /** えぐれが、上の岩が持ちこたえられる長さを超えたら、板状に落とす。縁のマスが尽きたら、マスを滝つぼの底まで下げる */
  topple(i) {
    const s = this.bedrock.sediment, w = s.water, j = this.by[i], height = s.rock[i] - s.rock[j];
    if (this.notch[i] <= 0) return;
    if (height <= 0) { this.reset(i, -1); return; }
    const tension = this.average(i, s.rock[j], s.rock[i], (t) => this.props(t).tension);
    if (this.notch[i] < overhang(tension, height, this.weight)) return;
    const slab = Math.min(this.notch[i], w.dx * (1 - this.eaten[i])), volume = (slab * height) / w.dx;
    this.spent[i] += volume;
    this.eaten[i] += slab / w.dx;
    this.notch[i] = 0;
    this.deliver(j, volume);
    this.fallen += volume * w.dx * w.dx;
    this.falls++;
    if (this.eaten[i] >= 1 - 1e-9) {
      // 縁のマスがまるごと崩れた。マスの岩を滝つぼの底まで下げ、まだ落としていない分を足す
      const lower = Math.max(this.spent[i], height);
      this.deliver(j, lower - this.spent[i]);
      this.fallen += (lower - this.spent[i]) * w.dx * w.dx;
      s.rock[i] -= lower;
      this.notch[i] = this.eaten[i] = this.spent[i] = 0;
      this.by[i] = -1;
      this.retreats++;
      s.settle(i);
    }
  }

  /**
   * 落ちた岩（体積 ÷ マスの面積）を、滝つぼのマス j に砂利・砂・泥として積もらせる。walls.js の deliver と同じく、
   * 岩は土砂より haste 倍速く変わるので、土砂の時間に見合う 1/haste だけを積もらせ、残りは川が運び去ったとみなす
   */
  deliver(j, volume) {
    if (volume <= 0) return;
    const B = this.bedrock, s = B.sediment, area = s.water.dx ** 2, keep = 1 / Math.max(1, B.haste * B.slowed);
    for (let m = 0; m < this.n; m++) {
      const all = this.rubble[m] * volume, stay = all * keep;
      this.made[m] += all * area;
      this.away[m] += (all - stay) * area;
      s.deep[m][j] += stay;
    }
    s.settle(j);
  }

  /** 岩の高さにまだ表していない、落ちた岩の体積（m³） */
  owed() { let a = 0; for (const v of this.spent) a += v; return a * this.bedrock.sediment.water.dx ** 2; }
}
