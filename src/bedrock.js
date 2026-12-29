// 岩盤が削れる計算。土砂の計算（sediment.js）の上に重ねて使う。単位は SI。
//
// 岩の実験室（rock.js）は砂利を1粒ずつ追うので、数 km の谷には重すぎる。そこで、その粒の計算と
// 合うことを確かめた式を、土砂の計算と同じマスの上で使う。
//
// 書いてある法則
//   1. 岩は、流れている砂利が当たったぶんだけ欠ける（道具の効果）。砂利が流れていなければ削れない。
//   2. 川底に積もった堆積物は、その下の岩を守る（覆いの効果）。覆い具合は土砂の計算が決める。
//   3. 欠けた岩は細かい粒になって水に入る。岩も土砂も、体積は増えも減りもしない。
//   4. 砂利も、当たるたびに自分の強さに応じて欠け、細かい粒になる。
// 「滝」「峡谷」「砂利が多すぎると削れない」という処理はない。
//
// 使っている式
//   削れる速さ: Sklar & Dietrich (2004) の跳ねる砂利の式
//     E = 0.08 R g ρs chip(σ) qs (τ*/τc − 1)^−0.52 (1 − (u*/wf)²)^1.5 × (覆われていない割合)
//     chip(σ) は 1 J の衝突で欠ける体積（rock.js と同じ）。粒の計算（rock.js）はこの式と2割以内で合う
//   覆われている割合: 堆積物の量 ÷ 流れがかき混ぜる層の量（1 まで）。
//     土砂の計算では、川底から巻き上げられる量が「かき混ぜる層の埋まり具合」に比例するので、
//     流れが運べる量 qt に対して qs だけ送られると、覆いは qs/qt に落ち着く（Sklar & Dietrich の (1 − qs/qt) と同じ）

import { chip } from './rock.js';
import { DRY, GRAVITY as g } from './water.js';
import { World } from './world.js';

/** Sklar & Dietrich (2004) が式を合わせたときの、粒が動き出すシールズ数 */
const START = 0.03;
const WATER = 1000;
const ROOT_2PI = Math.sqrt(2 * Math.PI);

/** 砂利が岩に当たる勢いの、流れの強さによる補正。stress は摩擦速度の2乗（m²/s²）。浮いて流れる粒は0 */
export function impact(stress, size, excess, fall) {
  const stage = stress / (excess * g * size * START);
  if (stage <= 1) return 0;
  const lift = 1 - stress / (fall * fall);
  return lift > 0 ? (stage - 1) ** -0.52 * lift * Math.sqrt(lift) : 0;
}

export class Bedrock {
  /**
   * @param {import('./sediment.js').Sediment|World} base 土砂の計算か、基盤（world.js）。土砂の計算を渡すと、基盤をここで作る
   * @param {object} o
   * @param {import('./strata.js').Strata|number|((x:number, y:number, z:number) => number)} [o.strata] 地層モデル。基盤を作るときだけ使う
   * @param {number|((x:number, y:number, z:number) => number)} [o.strength] 前からの書き方。岩の引張強度（Pa）を場所と高さ（m）で決める
   * @param {number} [o.haste] 岩が削れる速さの早回し（基盤を作るときだけ）。1にすると、土砂の早回しと同じ倍率になる
   * @param {number} [o.toughness] 砂利の引張強度（Pa）。0 にすると砂利は欠けない。粒に toughness があれば、そちらを使う
   * @param {number[]} [o.debris] 欠けた岩と砂利が、どの粒になるかの割合。省くといちばん細かい粒
   * @param {number} [o.most] 1回に岩を下げる深さの上限（m、基盤を作るときだけ）。超えそうなときは早回しを自動で下げる
   */
  constructor(base, { strata, strength, haste = 1, toughness = 10e6, debris, most = 0.02, flood = 1 } = {}) {
    const world = base instanceof World ? base : new World(base, { strata: strata ?? strength, haste, most, flood });
    const sediment = world.sediment;
    Object.assign(this, { world, sediment, toughness });
    const { grains } = sediment, n = grains.length;
    if (!debris) {
      const fine = grains.reduce((a, G, k) => (G.size < grains[a].size ? k : a), 0);
      debris = grains.map((_, k) => (k === fine ? 1 : 0));
    }
    this.debris = debris;
    this.start = Float64Array.from(sediment.rock);
    this.cut = new Float64Array(sediment.water.size); // このマスで岩が下がる速さ（m/秒、早回し後）。描画用
    this.made = grains.map(() => 0); // 岩から生まれた粒（m³）
    this.worn = grains.map(() => 0); // 欠けて減った砂利（m³）
    this.gained = grains.map(() => 0); // 砂利が欠けて生まれた粒（m³）
    this.removed = 0; // 削れた岩（m³）
    this.drop = new Float64Array(sediment.water.size);
    // そのマスで跳ねている砂利が、川底 1 m² に1秒に当てる勢い。chip（rock.js）を掛けると、むき出しの岩が下がる速さ（m/秒、早回し前）。
    // 大岩の計算（boulders.js）が、大岩の欠け方に使う
    this.blow = new Float64Array(sediment.water.size);
    this.rate = new Float64Array(n);
    // 谷の壁の計算（walls.js）が使う。そのマスで跳ねている砂利が、壁 1 m² に1秒にぶつけるエネルギー（W/m²）と、跳ぶ高さ（m）
    this.side = new Float64Array(sediment.water.size);
    this.band = new Float64Array(sediment.water.size);
    world.add(this);
  }

  // 岩の時計と早回しは基盤が持つ。前からの名前で読めるようにしておく
  get time() { return this.world.time; }
  get slowed() { return this.world.slowed; }
  get haste() { return this.world.haste; }
  set haste(v) { this.world.haste = v; }
  get most() { return this.world.most; }
  get strata() { return this.world.strata; }
  /** 割れ目のない岩の引張強度（Pa）。場所はマスの番号 */
  strength(x, y, z) { return this.world.strata.tensile(x, y, z); }

  act(dt) { this.wear(dt); }

  /** マス i の岩が、堆積物と大岩（boulders.js）に覆われている割合 */
  covered(i) {
    const s = this.sediment, big = this.world.boulders;
    let all = 0;
    for (let k = 0; k < s.top.length; k++) all += s.top[k][i] + s.deep[k][i];
    return big ? Math.min(1, all / s.layer + big.cover[i]) : Math.min(1, all / s.layer);
  }

  wear(dt) {
    const s = this.sediment, w = s.water, { grains, load, pull } = s, n = grains.length;
    const { h, hu, hv, row, dx } = w, area = dx * dx, outlets = s.outlets;
    const factor = grains.map((G) => 0.08 * G.excess * g * (G.excess + 1) * WATER);
    const own = this.toughness > 0 ? chip(this.toughness) : 0;
    const fine = this.debris;
    let deepest = 0;
    this.drop.fill(0);
    this.blow.fill(0);
    this.side.fill(0);
    this.band.fill(0);
    for (let y = 0; y < w.ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
        const d = h[i];
        if (d <= DRY || pull[i] <= 0) continue;
        const flow = Math.hypot(s.qx[i], s.qy[i]); // 流れを代表する流量（sediment.js の qx, qy）
        // 砂利ごとに、流れている量と当たる勢いから「1秒に当たるエネルギー ÷ (chip の逆数)」を求める
        let hit = 0, moving = 0;
        for (let k = 0; k < n; k++) {
          const G = grains[k], c = load[k][i];
          this.rate[k] = 0;
          if (c <= 0) continue;
          const f = impact(pull[i], G.size, G.excess, G.fall);
          if (f === 0) continue;
          const carried = (c / d) * flow, strike = factor[k] * carried * f; // 1秒・1 m² あたり、chip に掛ける量
          this.rate[k] = strike;
          hit += strike;
          // 壁に横から当たる分。跳ねる砂利は、速さ us・高さ hs の層を流れ、川底近くの乱れの横向きのゆらぎ
          // （標準偏差 1.63 u*、Nezu & Nakagawa, 1993）で壁へ向かう。ゆらぎを正規分布とすると、
          // 壁 1 m² に1秒にぶつかる粒の体積は 濃さ × σ/√(2π)、1回の勢いの平均は 2σ² ×（質量/2）
          const over = pull[i] / (G.excess * g * G.size * START) - 1;
          const us = 1.56 * Math.sqrt(G.excess * g * G.size) * over ** 0.56, hs = 1.44 * G.size * Math.sqrt(over), sway = 1.63 * Math.sqrt(pull[i]);
          this.side[i] += ((G.excess + 1) * WATER * carried * sway * sway * sway) / (ROOT_2PI * us * hs);
          this.band[i] += carried * hs;
          moving += carried;
        }
        if (moving > 0) this.band[i] /= moving;
        if (hit === 0) continue;
        this.blow[i] = hit;
        // 砂利は、岩に当たっても積もった砂利に当たっても、自分の強さに応じて欠ける（早回ししない）
        if (own > 0) {
          for (let k = 0; k < n; k++) {
            if (this.rate[k] === 0) continue;
            const lost = Math.min(load[k][i], this.rate[k] * own * dt);
            load[k][i] -= lost;
            for (let m = 0; m < n; m++) load[m][i] += lost * fine[m];
            this.worn[k] += lost * area * s.haste;
            for (let m = 0; m < n; m++) this.gained[m] += lost * fine[m] * area * s.haste;
          }
        }
        if (outlets.has(i)) continue; // 流れ出る縁の岩は、川の下流端の高さ（侵食基準面）として動かさない
        const bare = 1 - this.covered(i);
        if (bare <= 0) continue;
        const v = hit * chip(this.strength(x, y, s.rock[i])) * bare * dt * this.world.haste * s.haste;
        this.drop[i] = v;
        if (v > deepest) deepest = v;
      }
    }
    // 重ねたほかの計算（滝つぼなど）が前の回に岩を下げた速さも含めて、この回の早回しを基盤が決める
    const scale = this.world.pace(deepest, dt);
    this.cut.fill(0);
    if (deepest === 0) return;
    for (let y = 0; y < w.ny; y++) {
      for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
        const v = this.drop[i] * scale;
        if (v === 0) continue;
        this.cut[i] = v / dt;
        s.rock[i] -= v;
        this.removed += v * area;
        // 欠けた岩は、水の中の細かい粒になる。水の中の量は、早回し前の単位で持つ
        this.world.chips(i, v, fine, this);
        s.settle(i);
      }
    }
  }

  /** 粒ごとの収支（m³）。基盤に登録したすべての計算の分を含む（world.js の ledger） */
  ledger() { return this.world.ledger(); }

  /** (x, y) で岩が削れた深さ（m） */
  depth(x, y) { const i = this.sediment.water.at(x, y); return this.start[i] - this.sediment.rock[i]; }
}
