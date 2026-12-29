// 斜面と雨の計算。水・土砂・岩をつないだ計算の基盤（world.js）に登録して使う。単位は SI（速さの係数だけ m/年）。
//
// 水の計算（water.js）は川と滝つぼの水を解く。川から上の斜面や崖、台地の上は水につかっていないので、
// そこで起きることを、雨と山の計算（upland.js）と斜面の計算（landslide.js）で確かめた法則で受け持つ。
// 暦の時計（world.js）で every 秒ごとにまとめて動かす（斜面の変化は川よりずっと遅い）。雨と風化は洪水の間も止まらない。
//
// 書いてある法則
//   1. 上を向いた岩は風化して土になる。土が厚いほど、下の岩は風化しにくい。
//   2. 土が載れないほど急な岩の面は、むき出しのまま、岩の種類ごとの速さで風化して下がる。
//      下の岩が上の岩より風化しやすいと、下だけが先に下がってえぐれになる。えぐれが、上の岩がひさしとして
//      持ちこたえられる長さを超えたら、岩は板状に折れて落ちる（谷の壁と同じ式）。
//   3. 土は低い方へ少しずつずり落ちる。急な所ほど速い。
//   4. 雨水は低い方へ集まり、集まった水が土を削って川まで運ぶ。
//   5. 雨の一部は地下へしみ込み、谷の壁の大きな崩れを調べるときの地下水面を上げる。
//   6. 岩も土も、体積は増えも減りもしない（土は岩よりすき間が多いぶん、厚くなる）。
// 「崖が下がる」「ケスタ」「滝が下がる」という処理はない。
//
// 使っている式
//   土になる速さ   : 岩の風化の速さ × exp(−土の厚さ / depth)（Heimsath et al., 1997）
//   崖の面の風化   : 面を縦に6段に分け、上から順に「その段より上でいちばん遅い速さ」までは面ごと下がる。
//                    それより速い分は、上の岩を残して下だけが削れる（えぐれ）
//   ひさしの折れ   : 長さ L、厚さ H の片持ちの岩の根元の引張応力 3γL²/H が、岩の塊の引張強度を超えたら折れる（strata.js）
//   土のずり落ち   : D S / (1 − (S/Sc)²)（Roering et al., 1999）。土が薄いと動く量も減る（upland.js と同じ）
//   雨が土を流す   : K A^m S^n（upland.js の hydraulics。雨量とマニング則から K・m・n を導く）。水の向きは D∞ 法
//
// 岩の種類の weathering は「むき出しの岩の面が1年に下がる速さ（m/年）」。regolith は、風化した岩がなる粒の割合。

import { hydraulics, Upland } from './upland.js';
import { overhang } from './strata.js';
import { DRY } from './water.js';

const YEAR = 3.156e7;
/** 崖の面を縦に分ける段の数 */
const PARTS = 6;
const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * 岩の種類の風化の速さ（m/年）。決めていない岩は、軟らかい岩（引張強度 2 MPa で 5 mm/年）と
 * 硬い岩（8 MPa で 0.2 mm/年）の2点を、両対数でつないだ線から決める
 */
export function weatheringOf(rock) {
  if (rock.weathering != null) return rock.weathering;
  return 2e-4 * (8e6 / rock.tensile) ** (Math.log(25) / Math.log(4));
}

export class Slopes {
  /**
   * @param {import('./bedrock.js').Bedrock} bedrock
   * @param {object} o
   * @param {number} [o.rain] 雨の量（m/年）
   * @param {number} [o.runoff] 雨のうち、地面を流れて川へ出る割合
   * @param {number} [o.soak] 雨のうち、地下へしみ込んで地下水になる割合
   * @param {number} [o.depth] 風化の効きが 1/e になる土の厚さ（m）
   * @param {number} [o.creep] 土のずり落ちやすさ D（m²/年）
   * @param {number} [o.steepest] 土のずり落ちが急に速くなる限界の勾配 Sc
   * @param {number} [o.softSoil] 土は、雨と山の計算の岩の何倍削れやすいか
   * @param {number} [o.every] まとめて動かす間隔（暦の秒）
   * @param {number[]} [o.regolith] 風化した岩がなる粒の割合。岩の種類に regolith がないときに使う。省くと、いちばん粗い粒を除いて等分
   * @param {number[]} [o.rubble] 崖が折れて落ちた岩がなる粒の割合。岩の種類に rubble がないときに使う
   */
  constructor(bedrock, { rain = 1.5, runoff = 0.65, soak = 0.15, depth = 0.5, creep = 0.01, steepest = 0.9, softSoil = 3, every = 0.25 * YEAR, regolith, rubble } = {}) {
    Object.assign(this, { bedrock, world: bedrock.world, rain, runoff, soak, depth, creep, steepest, softSoil, every });
    const s = bedrock.sediment, w = s.water, { nx, ny } = w, n = s.grains.length;
    this.n = n;
    if (!regolith) {
      const coarse = s.grains.reduce((a, G, k) => (G.size > s.grains[a].size ? k : a), 0);
      regolith = s.grains.map((_, k) => (k === coarse || n === 1 ? (n === 1 ? 1 : 0) : 1 / (n - 1)));
    }
    this.regolith = regolith;
    this.rubble = rubble ?? s.grains.map((_, k) => [0.5, 0.3, 0.2][k] ?? 0);
    const { K, m, n: power } = hydraulics({ runoff: rain * runoff });
    Object.assign(this, { K, m, power });
    // 雨水の向きと集水面積は、雨と山の計算（upland.js）の route をそのまま使う。川のマスを流れ出し口にする
    this.land = new Upland({ nx, ny, dx: w.dx, height: new Float64Array(nx * ny), K, m, n: power, creep, uplift: 0, edges: { west: 'wall', east: 'wall', north: 'wall', south: 'wall' } });
    this.world.recharge = (rain * soak) / YEAR; // 谷の壁の大きな崩れを調べるときの、地下水へのしみ込み（m/秒）
    const size = w.size;
    this.notch = new Float64Array(size * 4); // 崖の面ごとの、えぐれの奥行き（m）。面は [東, 西, 南, 北]
    this.hollow = new Float64Array(size * 4); // えぐれで失った岩の体積 ÷ マスの面積（m）。ひさしが落ちるまで岩の高さには表さない
    this.carried = s.grains.map(() => new Float64Array(nx * ny)); // 雨水が運んでいる土（作業用）
    this.made = s.grains.map(() => 0); // 岩から生まれた土と岩くず（m³）
    this.away = s.grains.map(() => 0); // 川に入った土のうち、早回しの間に川が運び去ったとみなした粒と、域外へ流れた土（m³）
    this.weathered = 0; // 上を向いた岩が土になった体積（m³）
    this.faced = 0; // 崖の面が風化して落ちた体積（m³、えぐれを含む）
    this.fallen = 0; // ひさしが折れて落ちた岩（m³）
    this.falls = 0; // ひさしが折れた回数
    this.crept = 0; // 土のずり落ちで川に入った土（m³）
    this.washed = 0; // 雨水が川まで運んだ土（m³）
    this.touched = new Uint8Array(size); // 前に動かしてから、一度でも水が来たマス
    this.pending = 0; // まだ動かしていない暦の時間（秒）
    this.time = 0; // 動かした暦の時間（秒）
    this.world.add(this);
  }

  act(dt) {
    // 水のふちのマスは、ぬれたり乾いたりをくり返す。一度でも水が来たマスは、次に動かすまで川として扱う
    const w = this.bedrock.sediment.water, { h, row, ny } = w, touched = this.touched;
    for (let y = 0; y < ny; y++) for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) if (h[i] > DRY) touched[i] = 1;
    this.pending += this.world.calendar(dt);
    if (this.pending < this.every) return;
    const years = this.pending / YEAR;
    this.pending = 0;
    this.run(years);
    touched.fill(0);
  }

  /** years 年ぶんをまとめて動かす */
  run(years) {
    this.weather(years);
    this.faces(years);
    this.slide(years);
    this.wash(years);
    this.time += years * YEAR;
  }

  /**
   * 水が少しでもあるマスは、土砂の計算が土砂時間で粒を動かす。そこへ岩の時計で土を作ったり置いたりすると、
   * 川に入る土が早回しの倍率だけ多くなる。なので、水のある（あった）マスは川として扱い、土は必ず put で渡す
   */
  wet(i) { const s = this.bedrock.sediment; return s.water.h[i] > DRY || this.touched[i] === 1 || !!s.outlets?.has(i); }

  /** マス i の土（堆積物）の厚さ（m） */
  soil(i) { return this.bedrock.sediment.loose(i); }

  /** マス i から土を solid（粒の体積 ÷ マスの面積）だけ取り、粒ごとの量を返す */
  take(i, solid) {
    const s = this.bedrock.sediment, n = this.n;
    let all = 0;
    for (let k = 0; k < n; k++) all += s.top[k][i] + s.deep[k][i];
    const got = new Array(n).fill(0);
    if (all <= 0 || solid <= 0) return got;
    const f = Math.min(1, solid / all);
    for (let k = 0; k < n; k++) {
      const a = s.top[k][i] * f, b = s.deep[k][i] * f;
      s.top[k][i] -= a; s.deep[k][i] -= b; got[k] = a + b;
    }
    s.settle(i);
    return got;
  }

  /**
   * 土や岩くず amounts（粒ごとの体積 ÷ マスの面積）をマス j に置く。川のマスなら、崩れた岩と同じく
   * 早回しに見合う分だけを川底に積もらせる（world.js の deliver）。fresh は、岩から今生まれた粒か
   */
  put(j, amounts, fresh) {
    const s = this.bedrock.sediment, area = s.water.dx ** 2;
    if (fresh) for (let k = 0; k < this.n; k++) this.made[k] += amounts[k] * area;
    if (this.wet(j)) { this.world.deliver([[j, 1]], amounts, this, false); return; }
    for (let k = 0; k < this.n; k++) s.deep[k][j] += amounts[k];
    s.settle(j);
  }

  /** 岩の種類 rock が風化したときになる粒の割合 */
  crumbs(rock) { return rock.regolith ?? this.regolith; }

  /** 1. 上を向いた岩が土になる */
  weather(years) {
    const s = this.bedrock.sediment, w = s.water, { nx, ny, dx } = w, { depth } = this, solid = s.solid, W = this.world;
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < nx; x++, i++) {
        if (this.wet(i)) continue;
        const rock = W.strata.rockAt(x, y, s.rock[i] - 1e-3), rate = weatheringOf(rock), H = this.soil(i);
        // 土の厚さ H は dH/dt = (rate / solid) exp(−H / depth) で増える（厳密解）。岩はその solid 倍だけ下がる
        const next = depth * Math.log(Math.exp(H / depth) + (rate * years) / (solid * depth)), lost = (next - H) * solid;
        if (!(lost > 0)) continue;
        s.rock[i] -= lost;
        this.weathered += lost * dx * dx;
        // 土が載れないほど急なマス（隣より安息角を超えて高い）では、できた土はいちばん低い隣へ落ちる
        let to = i, drop = s.repose * dx;
        for (const [a, b] of NEAR) {
          if (x + a < 0 || x + a >= nx || y + b < 0 || y + b >= ny) continue;
          const j = i + a + b * w.stride, e = w.z[i] - w.z[j];
          if (e > drop) { drop = e; to = j; }
        }
        this.put(to, this.crumbs(rock).map((c) => c * lost), true);
      }
    }
  }

  /** 2. 急な崖の面がむき出しのまま風化し、えぐれができたら、ひさしを折る */
  faces(years) {
    const s = this.bedrock.sediment, w = s.water, { nx, ny, dx, stride, h, z } = w, St = this.world.strata;
    const rates = new Float64Array(PARTS), steep = s.repose * dx;
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < nx; x++, i++) {
        for (let d = 0; d < 4; d++) {
          const a = x + NEAR[d][0], b = y + NEAR[d][1], f = i * 4 + d;
          if (a < 0 || a >= nx || b < 0 || b >= ny) continue;
          const j = i + NEAR[d][0] + NEAR[d][1] * stride, foot = z[j] + h[j], H = s.rock[i] - foot;
          // 土が載れる傾きなら、崖の面ではない。えぐれがあれば、失った岩をここで高さに表す
          if (H <= steep) { if (this.hollow[f] > 0 || this.notch[f] > 0) this.forget(i, f); continue; }
          // 上から順に、その段より上でいちばん遅い速さまでは面ごと下がる。それより速い分がえぐれになる
          let slowest = Infinity, retreat = 0, hollow = 0, deepest = 0, start = -1;
          for (let k = 0; k < PARTS; k++) {
            const r = weatheringOf(St.rockAt(x, y, s.rock[i] - ((k + 0.5) / PARTS) * H));
            rates[k] = r;
            slowest = Math.min(slowest, r);
            retreat += slowest;
            const over = r - slowest;
            if (over > 0) { hollow += over; if (start < 0) start = k; deepest = Math.max(deepest, over); }
          }
          const part = (H / PARTS) * years / dx; // 段ごとの、面1 m が下がると失う体積 ÷ マスの面積
          const down = retreat * part, eaten = hollow * part;
          if (down > 0) {
            // 面ごと下がった分は、マスの岩の高さを下げて表す。風化した岩は足元に積もる
            const mix = this.mixOf(x, y, foot, s.rock[i], (r) => this.crumbs(r));
            s.rock[i] -= down;
            s.settle(i);
            this.put(j, mix.map((c) => c * down), true);
          }
          if (eaten > 0) {
            const lo = s.rock[i] - H, mix = this.mixOf(x, y, lo, lo + (1 - start / PARTS) * H, (r) => this.crumbs(r));
            this.notch[f] += deepest * years;
            this.hollow[f] += eaten;
            this.put(j, mix.map((c) => c * eaten), true);
            this.topple(i, j, f, x, y, H, start);
          }
          this.faced += (down + eaten) * dx * dx;
        }
      }
    }
  }

  /** 面 f のえぐれが、上の岩のひさしが持ちこたえられる長さを超えたら、板状に落とす */
  topple(i, j, f, x, y, H, start) {
    const s = this.bedrock.sediment, w = s.water, St = this.world.strata, top = s.rock[i], thick = (start / PARTS) * H;
    if (thick <= 0) return;
    let tension = 0;
    for (let k = 0; k < 5; k++) tension += St.mass(St.rockAt(x, y, top - ((k + 0.5) / 5) * thick)).tension / 5;
    const weight = St.average(x, y, top - thick, top, (r) => r.weight, 5);
    if (this.notch[f] < overhang(tension, thick, weight)) return;
    // ひさしの幅 slab の柱がまるごと落ちる。えぐれの分はもう岩くずとして足元に置いたので、ひさしの分だけを落とす
    const slab = Math.min(this.notch[f], w.dx), fall = Math.min(H, (slab * thick) / w.dx);
    const mix = this.mixOf(x, y, top - thick, top, (r) => r.rubble ?? this.rubble), big = this.world.boulders;
    s.rock[i] -= fall + this.hollow[f];
    s.settle(i);
    // 大岩の計算（boulders.js）があれば、落ちた岩は割れ目の大きさの大岩になる
    if (big) big.receive([[j, 1]], fall, [0, 1, 2, 3].map((k) => St.rockAt(x, y, top - ((k + 0.5) / 4) * thick)), (spots, amounts) => this.put(j, amounts, true));
    else this.put(j, mix.map((c) => c * fall), true);
    this.fallen += fall * w.dx * w.dx;
    this.falls++;
    this.notch[f] = 0; this.hollow[f] = 0;
  }

  /** 崖の面がなくなった。えぐれで失った岩を、マスの高さに表す */
  forget(i, f) {
    const s = this.bedrock.sediment;
    s.rock[i] -= this.hollow[f];
    this.notch[f] = this.hollow[f] = 0;
    s.settle(i);
  }

  /** マス (x, y) の高さ lo から hi までの岩がなる粒の割合（厚さ方向の平均）。pick は岩の種類から割合を選ぶ */
  mixOf(x, y, lo, hi, pick) {
    const St = this.world.strata, parts = [0, 1, 2, 3].map((k) => pick(St.rockAt(x, y, lo + ((k + 0.5) / 4) * (hi - lo))));
    if (parts.every((c) => c === parts[0])) return parts[0];
    return parts[0].map((_, m) => parts.reduce((a, c) => a + c[m], 0) / 4);
  }

  /** 3. 土のずり落ち。川のマスへ落ちた土は川に渡す */
  slide(years) {
    const s = this.bedrock.sediment, w = s.water, { nx, ny, dx, stride, z } = w, { creep, steepest, depth } = this, most = 12;
    const moves = [];
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < nx; x++, i++) {
        for (let d = 0; d < 2; d++) {
          if (d === 0 ? x === nx - 1 : y === ny - 1) continue;
          const j = i + (d === 0 ? 1 : stride), wi = this.wet(i), wj = this.wet(j);
          if (wi && wj) continue;
          const slope = (z[i] - z[j]) / dx, part = Math.abs(slope) / steepest;
          const speed = part * part < 1 - 1 / most ? 1 / (1 - part * part) : most;
          const from = slope > 0 ? i : j, to = slope > 0 ? j : i;
          if (this.wet(from)) continue; // 川の中の土は、土砂の計算が動かす
          const H = this.soil(from);
          if (H <= 0) continue;
          // 動くのは土だけ。薄いと動く量も減る（upland.js と同じ）
          const v = Math.min((creep * speed * Math.abs(slope) * years) / dx * (1 - Math.exp(-H / depth)), H / 8);
          if (v > 0) moves.push(from, to, v);
        }
      }
    }
    const solid = s.solid, area = dx * dx;
    for (let k = 0; k < moves.length; k += 3) {
      const from = moves[k], to = moves[k + 1], got = this.take(from, moves[k + 2] * solid);
      if (this.wet(to)) this.crept += got.reduce((a, b) => a + b, 0) * area;
      this.put(to, got, false);
    }
  }

  /** 4. 雨水が集まって土を削り、川まで運ぶ */
  wash(years) {
    const s = this.bedrock.sediment, w = s.water, { nx, ny, dx } = w, L = this.land, n = this.n, solid = s.solid, area = dx * dx;
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < nx; x++, i++) {
        const k = y * nx + x;
        L.z[k] = w.z[i];
        L.fixed[k] = this.wet(i) || (y === ny - 1 && s.outlets?.size > 0) ? 1 : 0;
      }
    }
    L.route();
    const { area: A, slope, first, second, share, order, fixed } = L, carried = this.carried;
    for (const c of carried) c.fill(0);
    for (let o = order.length - 1; o >= 0; o--) {
      const k = order[o], x = k % nx, y = (k / nx) | 0, i = w.at(x, y);
      if (fixed[k]) {
        const got = carried.map((c) => c[k]);
        if (!got.some((v) => v > 0)) continue;
        if (this.wet(i)) { this.washed += got.reduce((a, b) => a + b, 0) * area; this.put(i, got, false); }
        else for (let m = 0; m < n; m++) this.away[m] += got[m] * area; // 域外へ流れ出た
        continue;
      }
      if (slope[k] > 0) {
        const H = this.soil(i);
        if (H > 0) {
          const cut = Math.min(H, this.softSoil * this.K * A[k] ** this.m * slope[k] ** this.power * years, Math.max(0, 0.5 * (L.z[k] - L.z[first[k]])));
          if (cut > 0) { const got = this.take(i, cut * solid); for (let m = 0; m < n; m++) carried[m][k] += got[m]; }
        }
      }
      const a = first[k], b = second[k];
      if (a < 0) { // 行き先のない所では、運んできた土をそこに置く
        const got = carried.map((c) => c[k]);
        if (got.some((v) => v > 0)) this.put(i, got, false);
        continue;
      }
      for (let m = 0; m < n; m++) { const v = carried[m][k]; carried[m][a] += v * (1 - share[k]); carried[m][b] += v * share[k]; }
    }
  }

  /** 岩の高さにまだ表していない、えぐれで失った岩の体積（m³） */
  owed() { let a = 0; for (const v of this.hollow) a += v; return a * this.bedrock.sediment.water.dx ** 2; }
}
