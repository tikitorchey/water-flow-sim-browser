// 岩の塊がはがれる計算（プラッキング）。水・土砂・岩をつないだ計算の基盤（world.js）に登録して使う。単位は SI。
//
// 岩は割れ目で塊に分かれている。川底の塊は、まわりの塊に支えられているので、流れに引きずられても動かない。
// ところが、下流側の面がむき出しの塊（段の縁など）は、下流側から支えるものがないので、流れに押されて倒れたり
// すべったりして、はがれる。はがれた塊は大岩（boulders.js）になって下に落ちる。
//
// 書いてある法則
//   1. どのマスでも、隣のマス側の縁に並ぶ塊1列を同じように調べる。塊の大きさは、その高さの岩の割れ目の間隔で決まる。
//   2. 隣の地面（大岩や堆積物を含む）より高い分が、塊のむき出しの面。むき出しが塊の高さより低ければ、
//      塊は下の方を支えられていて、支えの角を軸に倒れるしかない。
//   3. 塊を押す・倒す力: 流れが上面を引きずる力、塊の出っ張りに流れが当たる力、割れ目にしみた水が後ろと下から押す力。
//      こらえる力: 塊の重さ、上の水の重さ、下流側の水の圧力、割れ目の面の摩擦（引っかかり）。
//   4. 段の縁を水が流れ落ちる所では、水は薄く速くなり、上から押さえる水圧もなくなる（縁から先に支えがない）。
//   5. 流れの速さは乱れで揺らぐ。平均では足りなくても、強い揺らぎがたまに条件を超える。その確率と、
//      強い揺らぎが来る頻度から、1列がはがれる頻度を決める。平均で超えていれば、すぐにはがれる。
//   6. はがれた塊は、隣のマスに大岩として積もる。積もった大岩は、次の塊を支える。
//      はがれるのは、マスのいちばん上の層の、縁の1列ずつ。縁は列の長さずつマスの奥へ下がる。
//      マスより細かい縁の後退は形に表せないので、上の層がマスの端から端まではがれたら、マスの岩を層の厚さだけ下げる
//      （それまでは、はがれた体積を内部で数える）。マスの平均として少しずつ下げると、縁のマスがくぼみになって水が集まり、
//      本当はない速い流れで、はがれが止まらなくなる。
// 「滝」「滝が下がる」「縁だけをはがす」という処理はない。平らな川底の塊は、下流側がむき出しにならないので、ほとんどはがれない。
//
// 使っている式
//   倒れ       : 下流側の下の角（支えがあれば支えの角）のまわりの力のモーメント。重さ・浮力・上面の引きずる力・
//                出っ張りに当たる流れの力を比べる形は Lamb & Dietrich (2009)。出っ張りは塊の長さの1割、抗力係数 1（同じ論文の値）
//   すべり     : 下流側がすべてむき出しのとき。押す力 > 摩擦係数 tan(割れ目の摩擦角) × (重さ − 押し上げ)
//   割れ目の水 : 後ろの割れ目は、上面の水圧から下へ静水圧で増える。底の割れ目は、後ろの割れ目の底から、
//                下流側の出口（むき出しの面の下端）まで直線で下がる
//   縁の水     : 縁を流れ落ちる所の水深は限界水深の 0.715 倍（Rouse, 1936）。上面の水圧は 0
//   引きずる力 : マニングの摩擦（水の計算と同じ n）。摩擦速度² = g n² U² / h^(1/3)
//   揺らぎ     : 川底近くの流れの速さの揺らぎの標準偏差は、摩擦速度の約2倍（Nezu & Nakagawa, 1993）。正規分布とする
//   強い揺らぎの頻度: 川底の乱れの大きな塊（バースト）は、水深 ÷ 流速の 2.5 倍ほどの周期で来る（Nezu & Nakagawa, 1993 の 1.5〜3）

import { blockSize } from './boulders.js';
import { DRY, GRAVITY as g } from './water.js';

const WATER = 1000;
/** 縁を流れ落ちる所の水深 ÷ 限界水深（Rouse, 1936） */
export const BRINK = 0.715;
/** 塊の出っ張り ÷ 塊の長さ（Lamb & Dietrich, 2009） */
export const PROTRUDE = 0.1;
/** 速さの揺らぎの標準偏差 ÷ 摩擦速度（Nezu & Nakagawa, 1993） */
export const SWAY = 2;
/** 強い揺らぎの周期 ÷ (水深 ÷ 流速) */
export const BURST = 2.5;
/** 縁が下の水面より、これ以上高いときだけ、水が流れ落ちるとみなす（m。falls.js と同じ） */
const LIFT = 0.01;
/** 1回に1つの縁からはがす列の上限 */
const MOST = 64;
const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** 相補誤差関数（Numerical Recipes の erfcc。相対誤差 1.2e-7 以下） */
export function erfc(x) {
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806
    + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/**
 * 縁の塊1列（流れの向きの長さ length、高さ height、幅 1 m）が、はがれ始める流速の2乗（m²/s²）。
 * @param {object} o
 * @param {number} o.length 塊の流れの向きの長さ（m）
 * @param {number} o.height 塊の高さ（m）
 * @param {number} o.exposed 下流側のむき出しの面の高さ（m）。塊の高さ以上なら、下流側は支えがない
 * @param {number} o.top 塊の上面の水圧（Pa）
 * @param {number} o.down 下流側の水面の、塊の底からの高さ（m。負なら水面は塊の底より下）
 * @param {number} o.friction 引きずる力の係数（摩擦速度² ÷ 流速²）
 * @param {number} o.density 岩の密度（kg/m³）
 * @param {number} o.grip 割れ目の面の摩擦係数
 * @returns {{topple:number, slide:number}} 倒れる流速²、すべる流速²（起きないなら Infinity）
 */
export function threshold({ length: L, height: H, exposed, top, down, friction, density, grip }) {
  const gw = WATER * g, zp = Math.max(0, H - exposed);
  if (zp >= H) return { topple: Infinity, slide: Infinity };
  // 後ろの割れ目の水圧 p = a − b z（z は塊の底から上へ）
  const a = top + gw * H, b = gw;
  const Tu = a * (H * H / 2 - zp * H) - b * (H * H * H / 3 - zp * H * H / 2), Fu = a * H - (b * H * H) / 2;
  // 下流側のむき出しの面の水圧（下流の水面より下だけ）
  const wet = Math.min(Math.max(down, zp), H) - zp, Dp = down - zp;
  const Tf = wet > 0 ? gw * ((Dp * wet * wet) / 2 - (wet * wet * wet) / 3) : 0, Ff = wet > 0 ? gw * (Dp * wet - (wet * wet) / 2) : 0;
  // 支えとの間の割れ目（むき出しの面の下端より下）の水圧。下端の水圧から下へ静水圧で増える
  const pe = gw * Math.max(0, down - zp), Tj = (pe * zp * zp) / 2 + (gw * zp * zp * zp) / 3;
  // 底の割れ目の押し上げ。後ろの割れ目の底から、下流側の割れ目の底まで直線で変わる
  const p0 = a, p1 = pe + gw * zp, Tb = L * L * (p0 / 3 + p1 / 6), Fb = (L * (p0 + p1)) / 2;
  const weight = density * g * L * H;
  // 倒れ: 回る軸（下流側の角、または支えの角）のまわりで、塊を下流へ倒す向きを正とする
  const still = Tu - Tf + Tj + Tb - (top * L * L) / 2 - (weight * L) / 2;
  const pull = WATER * friction * L + 0.5 * WATER * PROTRUDE * L; // 流速²に掛かる力（上面の引きずり + 出っ張りに当たる流れ）
  const topple = still >= 0 ? 0 : -still / ((H - zp) * pull);
  // すべり: 下流側に支えがないときだけ
  let slide = Infinity;
  if (zp === 0) {
    const normal = weight + top * L - Fb, push = Fu - Ff;
    slide = normal <= 0 ? 0 : Math.max(0, (grip * normal - push) / pull);
  }
  return { topple, slide };
}

/**
 * 1列がはがれる頻度（1/秒）。speed は縁で塊に向かう流速（m/s）、depth は縁の水深（m）、critical は threshold の小さい方
 */
export function frequency(speed, depth, friction, critical) {
  if (!(speed > 0) || !(critical < Infinity)) return 0;
  const period = (BURST * depth) / speed;
  if (speed * speed >= critical) return 1 / period;
  const sigma = SWAY * Math.sqrt(friction) * speed, gap = Math.sqrt(critical) - speed;
  return (0.5 * erfc(gap / (sigma * Math.SQRT2))) / period;
}

export class Plucking {
  /**
   * @param {import('./bedrock.js').Bedrock} bedrock
   * @param {object} o
   * @param {number[]} [o.rubble] はがれた塊を大岩にしないとき（大岩の計算がないとき）の粒の割合。岩の種類に rubble がないときに使う
   */
  constructor(bedrock, { rubble } = {}) {
    Object.assign(this, { bedrock, world: bedrock.world });
    const s = bedrock.sediment, w = s.water;
    this.rubble = rubble ?? s.grains.map((_, k) => [0.5, 0.3, 0.2][k] ?? 0);
    this.bite = new Float64Array(w.size * 4); // 縁ごとの、まだはがしていない列の数（期待値の積み残し）
    this.rate = new Float64Array(w.size); // マスの縁の、はがれる頻度のいちばん大きな値（列/年）。描画用
    this.taken = new Float64Array(w.size); // マスからはがれた岩の体積 ÷ マスの面積（m）。描画用
    this.gone = new Float64Array(w.size); // マスのいちばん上の層のうち、はがれた面積の割合。1 になったら、マスの岩を層の厚さだけ下げる
    this.spent = new Float64Array(w.size); // その層からはがれた岩の体積 ÷ マスの面積（m）。マスを下げるまで、岩の高さには表さない
    this.made = s.grains.map(() => 0); // 大岩にしなかった塊から生まれた粒（m³）
    this.away = s.grains.map(() => 0);
    this.rows = 0; // はがれた列の数
    this.removed = 0; // はがれた岩（m³）
    this.byRock = new Map(); // 岩の種類ごとの、はがれた岩（m³）
    this.world.add(this);
  }

  /**
   * マス i から、向き d の隣 j へ向かう縁の塊の状態。はがれないなら null
   * @returns {{rock:object, length:number, height:number, rate:number}|null} rate は1列がはがれる頻度（1/秒）
   */
  look(i, d, x, y) {
    const B = this.bedrock, s = B.sediment, w = s.water, { h, z, stride, manning } = w, W = this.world;
    const [ex, ey] = NEAR[d];
    const q = s.qx[i] * ex + s.qy[i] * ey;
    if (q <= 0) return null;
    const j = i + ex + ey * stride, exposed = s.rock[i] - z[j];
    if (exposed <= 0) return null;
    const rock = W.rockAt(i, s.rock[i] - 1e-3), L = rock.joints, H = rock.beds;
    const surface = z[j] + h[j], free = z[i] > surface + LIFT;
    const depth = free ? Math.min(h[i], BRINK * Math.cbrt((q * q) / g)) : h[i];
    if (depth <= DRY) return null;
    const speed = q / depth, friction = (g * manning * manning) / Math.cbrt(depth);
    const c = threshold({ length: L, height: H, exposed, top: free ? 0 : WATER * g * h[i], down: surface - (s.rock[i] - H),
      friction, density: (rock.weight * 1e3) / g, grip: Math.tan((rock.friction * Math.PI) / 180) });
    const rate = frequency(speed, depth, friction, Math.min(c.topple, c.slide)) * (1 - B.covered(i));
    return { rock, length: L, height: H, rate, j, exposed };
  }

  act(dt) {
    const B = this.bedrock, s = B.sediment, w = s.water, { h, row, nx, ny } = w, time = this.world.span(dt);
    if (time <= 0) return;
    this.rate.fill(0);
    for (let y = 0; y < ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
        if (h[i] <= DRY || s.outlets.has(i)) continue;
        for (let d = 0; d < 4; d++) {
          const a = x + NEAR[d][0], b = y + NEAR[d][1];
          if (a < 0 || a >= nx || b < 0 || b >= ny) continue;
          let o = this.look(i, d, x, y), f = i * 4 + d;
          if (!o || o.rate <= 0) continue;
          this.rate[i] = Math.max(this.rate[i], o.rate * 3.156e7);
          this.bite[f] += o.rate * time;
          // はがれるたびに、縁の形（むき出しの高さ、下に積もった大岩）が変わるので、頻度を調べ直す
          let rows = 0;
          while (this.bite[f] >= 1 && rows < MOST) {
            this.pluck(i, o);
            rows++;
            const before = o.rate;
            o = this.look(i, d, x, y);
            if (!o || o.rate <= 0) { this.bite[f] = 0; break; }
            this.bite[f] = (this.bite[f] - 1) * (o.rate / before);
          }
          if (this.bite[f] > MOST) this.bite[f] = MOST;
        }
      }
    }
  }

  /** 縁の塊1列をはがし、隣のマスに落とす */
  pluck(i, o) {
    const s = this.bedrock.sediment, w = s.water, area = w.dx * w.dx;
    const volume = (o.length * o.height) / w.dx; // 1列（縁の長さ dx、奥行き length、高さ height）の体積 ÷ マスの面積
    this.spent[i] += volume;
    this.gone[i] += o.length / w.dx;
    if (this.gone[i] >= 1 - 1e-9) { // 上の層がマスの端から端まではがれた
      s.rock[i] -= this.spent[i];
      s.settle(i);
      this.gone[i] = this.spent[i] = 0;
    }
    this.taken[i] += volume;
    this.removed += volume * area;
    this.rows++;
    this.byRock.set(o.rock, (this.byRock.get(o.rock) ?? 0) + volume * area);
    const big = this.world.boulders;
    if (big) big.add([[o.j, 1]], 1, volume, o.rock, blockSize(o.rock));
    else this.world.deliver([[o.j, 1]], (o.rock.rubble ?? this.rubble).map((m) => m * volume), this);
  }

  /** 岩の高さにまだ表していない、はがれた岩の体積（m³） */
  owed() { let a = 0; for (const v of this.spent) a += v; return a * this.bedrock.sediment.water.dx ** 2; }
}
