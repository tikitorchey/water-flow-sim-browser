// 大岩の計算。水・土砂・岩をつないだ計算の基盤（world.js）に登録して使う。単位は SI。
//
// 崩れた岩やはがれた塊は、すぐに砂利・砂・泥になるわけではない。岩は割れ目で割れるので、割れ目の間隔ほどの塊として
// 川に落ち、大きな洪水でしか動かず、ぶつかったり風化したりして少しずつ小さくなる。土砂の計算（sediment.js）の粒
// （いちばん大きくて砂利 3 cm）とは大きさが2桁違うので、別の入れ物で持つ。
//
// 書いてある法則
//   1. 大岩は川底に載る。川底はその分だけ高くなり（水は大岩を避ける）、大岩の下の岩は削れない。
//   2. 大岩は、流れが引きずる力が大岩の重さに比べて十分大きいときだけ、流れの向きに転がる。
//      運ばれる量は、砂利と同じ式で、その大きさの粒として求める。くぼみから出るには坂を登らなければならない。
//   3. 水の中の大岩は、跳ねる砂利や滝から落ちてくる砂利にたたかれて欠ける（岩の削れと同じ欠け方）。
//      水につかっていない大岩は、岩の種類ごとの速さで表面から風化する。
//   4. 欠けて小さくなった大岩は、1段小さい大きさに移る。いちばん小さい大岩は、さらに欠けると砂利になる。
//   5. 体積は増えも減りもしない（大岩・水の中の粒・積もった粒・域外へ出た分を合わせて）。
// 「滝つぼにたまる」「巨礫が残る」「流れを曲げる」という処理はない。
//
// 使っている式
//   動き出し     : シールズ数（流れの引きずる力 ÷ (水中の重さ × 直径)）が 0.03 を超えたら動く。砂利と同じ大きさの粒が
//                  並ぶ川底の 0.045〜0.05 より小さい（まわりより大きい粒は飛び出ていて動きやすい）。坂では砂利と同じ補正
//   運ばれる量   : Wong & Parker (2006)（sediment.js の bedload）。大岩が川底を覆う割合を掛ける
//   欠ける量     : 当たる勢い × chip（rock.js）。勢いは、岩の削れ（bedrock.js の blow）と滝つぼ（falls.js の blow）が求めた値。
//                  そのマスに当たる勢いのうち、大岩が覆う割合の分が大岩に当たる
//   風化         : 表面が weatheringOf（slopes.js）の速さで下がる。大岩の表面積は 6 × 体積 ÷ 直径
//   小さくなる   : 体積 V の段から、欠けた体積の 8/7 倍を1段小さい段へ移す。移した分の 1/8 だけが小さい大岩として残り、
//                  7/8 が欠けた粒になる（直径が半分になると体積は 1/8）
//   崩れた岩     : 割れ目の間隔（strata.js の joints と beds）でできる塊の、同じ体積の球の直径の大岩になる。
//                  一部（shatter）は落ちたときに砕けて、その岩の rubble の粒になる

import { bedload, grip } from './sediment.js';
import { chip } from './rock.js';
import { weatheringOf } from './slopes.js';
import { DRY, GRAVITY as g } from './water.js';

const YEAR = 3.156e7;
/** 大岩の直径の段（m）。大きい順。隣の段の体積は 8 倍違う */
export const SIZES = [4, 2, 1, 0.5, 0.25];
/** これより小さい塊は大岩にせず、砂利・砂・泥にする（いちばん小さい段と、その半分の段の境） */
export const SMALLEST = SIZES[SIZES.length - 1] / Math.SQRT2;
/** 大岩が動き出すシールズ数 */
export const START = 0.03;
/** 大岩の積み重なりの、すき間を除いた割合 */
const PACKED = 0.6;
/** 1層に並んだ大岩の体積 ÷ (覆う面積 × 直径)。球が平面にすき間なく並ぶと 0.5 ほど */
const LAYER = 0.5;

/** 割れ目の間隔で岩が割れてできる塊（長さ joints の正方形 × 高さ beds）と同じ体積の球の直径（m） */
export const blockSize = (rock) => Math.cbrt((6 / Math.PI) * rock.joints * rock.joints * rock.beds);

/** 直径 size の塊の体積を、段ごとの割合に分ける（両隣の段の間を、直径の対数で比例配分） */
export function sizeShares(size) {
  const shares = SIZES.map(() => 0), last = SIZES.length - 1;
  if (size >= SIZES[0]) { shares[0] = 1; return shares; }
  if (size <= SIZES[last]) { shares[last] = 1; return shares; }
  for (let k = 0; k < last; k++) {
    if (size <= SIZES[k] && size >= SIZES[k + 1]) {
      const t = Math.log(SIZES[k] / size) / Math.log(SIZES[k] / SIZES[k + 1]);
      shares[k] = 1 - t; shares[k + 1] = t;
      break;
    }
  }
  return shares;
}

export class Boulders {
  /**
   * @param {import('./bedrock.js').Bedrock} bedrock
   * @param {object} o
   * @param {number} [o.start] 大岩が動き出すシールズ数
   * @param {number} [o.shatter] 崩れた岩のうち、落ちたときに砕けて砂利・砂・泥になる割合
   * @param {number[]} [o.rubble] 砕けた岩と、いちばん小さい大岩が欠けた後の粒の割合。岩の種類に rubble がないときに使う
   */
  constructor(bedrock, { start = START, shatter = 0.2, rubble } = {}) {
    Object.assign(this, { bedrock, world: bedrock.world, start, shatter });
    const s = bedrock.sediment, w = s.water, n = s.grains.length;
    this.n = n;
    this.rubble = rubble ?? s.grains.map((_, k) => [0.5, 0.3, 0.2][k] ?? 0);
    const coarse = s.grains.reduce((a, G, k) => (G.size > s.grains[a].size ? k : a), 0);
    this.gravel = s.grains.map((_, k) => (k === coarse ? 1 : 0)); // いちばん小さい大岩が欠けた後に残る芯
    this.kinds = []; // 岩の種類ごとの {rock, v: 段ごとの体積 ÷ マスの面積（すき間を除く、m）}
    this.index = new Map();
    this.cover = new Float64Array(w.size); // 大岩が川底を覆う割合（1 まで）
    this.thick = new Float64Array(w.size); // 大岩が川底を高くする厚さ（m、すき間を含む）
    s.under = this.thick;
    this.moved = SIZES.map(() => new Float64Array(w.size)); // 作業用
    this.made = s.grains.map(() => 0); // 大岩から生まれた粒（m³）
    this.away = s.grains.map(() => 0);
    this.entered = 0; // 大岩になった岩（m³）
    this.exited = 0; // 域外へ転がり出た大岩（m³）
    this.worn = 0; // 欠けたり風化したりして粒になった大岩（m³）
    this.traveled = 0; // 大岩が転がった、体積 × 距離（m⁴）
    this.biggest = 0; // これまでに動いたいちばん大きな大岩の直径（m）
    this.world.boulders = this;
    this.world.add(this);
  }

  /** 岩の種類 rock の大岩の入れ物 */
  kind(rock) {
    let k = this.index.get(rock);
    if (k === undefined) {
      const size = this.bedrock.sediment.water.size;
      k = this.kinds.length;
      this.kinds.push({ rock, v: SIZES.map(() => new Float64Array(size)), chip: chip(rock.tensile), excess: ((rock.weight ?? 26) * 1e3) / (g * 1000) - 1 });
      this.index.set(rock, k);
    }
    return this.kinds[k];
  }

  /**
   * 崩れた岩 volume（体積 ÷ マスの面積）を受け取る。rocks は崩れた岩の種類を高さ方向に同じ間隔で拾ったもの。
   * spots [[マス, 重み]] に、割れ目の大きさの大岩として置く。砕けた分と、割れ目が細かくて大岩にならない岩は、
   * put(spots, amounts) で砂利・砂・泥として渡す（呼ぶ側の計算の決まりで、収支もそちらで数える）
   */
  receive(spots, volume, rocks, put) {
    if (volume <= 0) return;
    const share = volume / rocks.length, fine = this.bedrock.sediment.grains.map(() => 0);
    let total = 0;
    for (const [, weight] of spots) total += weight;
    for (const rock of rocks) {
      const size = blockSize(rock), crumbs = rock.rubble ?? this.rubble;
      const big = size >= SMALLEST ? share * (1 - this.shatter) : 0;
      for (let m = 0; m < fine.length; m++) fine[m] += (share - big) * crumbs[m];
      if (big > 0) this.add(spots, total, big, rock, size);
    }
    if (fine.some((v) => v > 0)) put(spots, fine);
  }

  /** 岩の種類 rock の、直径 size の塊 volume（体積 ÷ マスの面積）を spots に置く */
  add(spots, total, volume, rock, size) {
    const K = this.kind(rock), shares = sizeShares(size), area = this.bedrock.sediment.water.dx ** 2;
    for (const [i, weight] of spots) {
      for (let b = 0; b < SIZES.length; b++) if (shares[b] > 0) K.v[b][i] += (volume * shares[b] * weight) / total;
      this.refresh(i);
    }
    this.entered += volume * area;
  }

  /** マス i の大岩の覆う割合と厚さを決め直し、川底の高さを更新する */
  refresh(i) {
    let solid = 0, cover = 0;
    for (const K of this.kinds) for (let b = 0; b < SIZES.length; b++) { const v = K.v[b][i]; if (v > 0) { solid += v; cover += v / (LAYER * SIZES[b]); } }
    this.cover[i] = Math.min(1, cover);
    this.thick[i] = solid / PACKED;
    this.bedrock.sediment.settle(i);
  }

  act(dt) {
    const time = this.world.span(dt);
    if (time <= 0 || this.kinds.length === 0) return;
    this.roll(time);
    this.wear(time);
  }

  /** 2. 流れが強い所で、大岩を流れの向きの隣のマスへ転がす */
  roll(time) {
    const s = this.bedrock.sediment, w = s.water, { h, z, row, dx, nx, ny, stride } = w, area = dx * dx, outlets = s.outlets;
    const changed = new Set();
    for (const K of this.kinds) {
      for (let b = 0; b < SIZES.length; b++) {
        const v = K.v[b], move = this.moved[b], D = SIZES[b];
        move.fill(0);
        for (let y = 0; y < ny; y++) {
          for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
            if (v[i] <= 0) continue;
            if (outlets?.has(i)) { // 流れ出る縁の大岩は、域外へ出たとみなす（侵食基準面の高さを保つ）
              this.exited += v[i] * area; v[i] = 0; changed.add(i); continue;
            }
            if (h[i] <= DRY) continue;
            const stress = s.pull[i] + s.boost[i];
            if (stress < this.start * K.excess * g * D * 0.1) continue; // 坂の補正を最大に見ても動かない
            const ax = s.qx[i], ay = s.qy[i], alongX = Math.abs(ax) >= Math.abs(ay);
            if (ax === 0 && ay === 0) continue;
            const a = x + (alongX ? Math.sign(ax) : 0), c = y + (alongX ? 0 : Math.sign(ay));
            const j = a < 0 || a >= nx || c < 0 || c >= ny ? -1 : i + (alongX ? Math.sign(ax) : Math.sign(ay) * stride);
            // 流れの向きの坂（下りが正）。くぼみから出る大岩は、登り坂の分だけ動きにくい
            const slope = j >= 0 ? (z[i] - z[j]) / dx : 0;
            const cap = bedload(stress, D, K.excess, this.start, grip(slope, s.repose));
            if (cap <= 0) continue;
            const share = Math.min(1, this.cover[i] > 0 ? v[i] / (LAYER * D) / Math.max(1, this.coverRaw(i)) : 0);
            const go = Math.min(v[i], (cap * share * time) / dx);
            if (go <= 0) continue;
            v[i] -= go;
            if (j >= 0) move[j] += go; else this.exited += go * area;
            this.traveled += go * area * dx;
            if (D > this.biggest) this.biggest = D;
            changed.add(i); if (j >= 0) changed.add(j);
          }
        }
        for (const i of changed) if (move[i] > 0) v[i] += move[i];
      }
    }
    for (const i of changed) this.refresh(i);
  }

  /** マス i で、大岩を1層に並べたら川底の何倍を覆うか（1 を超えると重なっている） */
  coverRaw(i) {
    let cover = 0;
    for (const K of this.kinds) for (let b = 0; b < SIZES.length; b++) cover += K.v[b][i] / (LAYER * SIZES[b]);
    return cover;
  }

  /** 3, 4. 水の中では砂利にたたかれて欠け、乾いた所では風化して、小さくなる */
  wear(time) {
    const B = this.bedrock, s = B.sediment, w = s.water, { h, row, ny, dx } = w, area = dx * dx, W = this.world;
    const falls = W.processes.find((p) => p.blow && p !== B), last = SIZES.length - 1, years = time / W.flood / YEAR; // 風化は暦の時計
    const fine = B.debris, n = this.n;
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = w.at(0, y); x < w.nx; x++, i++) {
        if (this.cover[i] <= 0) continue;
        const wet = h[i] > DRY;
        const blow = wet ? B.blow[i] + (falls ? falls.blow[i] : 0) : 0;
        if (wet && blow <= 0) continue;
        // 当たる勢いは、大岩の表面積の割合で、段ごとに分ける
        let surface = 0;
        if (wet) for (const K of this.kinds) for (let b = 0; b <= last; b++) surface += K.v[b][i] / SIZES[b];
        let touched = false;
        for (const K of this.kinds) {
          const rate = wet ? 0 : (weatheringOf(K.rock) * years); // 風化で表面が下がる深さ（m）
          for (let b = 0; b <= last; b++) {
            const v = K.v[b][i];
            if (v <= 0) continue;
            // 欠ける体積 ÷ マスの面積
            let lost = wet ? blow * K.chip * this.cover[i] * ((v / SIZES[b]) / surface) * time : (6 * v / SIZES[b]) * rate;
            if (!(lost > 0)) continue;
            const shift = Math.min(v, (8 / 7) * lost);
            lost = (7 / 8) * shift;
            K.v[b][i] -= shift;
            const core = shift - lost; // 1段小さい大きさで残る分
            if (b < last) K.v[b + 1][i] += core;
            else this.toSediment(i, this.gravel.map((m) => m * core), wet);
            // 欠けた分は、水の中なら細かい粒として水に入れ、乾いた所なら風化した粒としてその場に積もらせる
            if (wet) W.chips(i, lost, fine, this);
            else this.toSediment(i, (K.rock.regolith ?? fine).map((m) => m * lost), false);
            this.worn += (b < last ? lost : shift) * area;
            touched = true;
          }
        }
        if (touched) this.refresh(i);
      }
    }
  }

  /** 大岩から生まれた粒 amounts（粒ごとの体積 ÷ マスの面積）をマス i に積もらせる */
  toSediment(i, amounts, wet) {
    const s = this.bedrock.sediment, area = s.water.dx ** 2;
    if (wet) { this.world.deliver([[i, 1]], amounts, this); return; }
    for (let m = 0; m < this.n; m++) { s.deep[m][i] += amounts[m]; this.made[m] += amounts[m] * area; }
    s.settle(i);
  }

  /** 大岩の体積（m³）。sizes を渡すと段ごと */
  stock(sizes = false) {
    const area = this.bedrock.sediment.water.dx ** 2, per = SIZES.map(() => 0);
    for (const K of this.kinds) for (let b = 0; b < SIZES.length; b++) { let a = 0; for (const v of K.v[b]) a += v; per[b] += a * area; }
    return sizes ? per : per.reduce((a, b) => a + b, 0);
  }

  /** マス i の大岩の体積（すき間を除く、m³）と、いちばん大きな大岩の直径（m） */
  at(i) {
    const area = this.bedrock.sediment.water.dx ** 2;
    let volume = 0, biggest = 0;
    for (const K of this.kinds) for (let b = 0; b < SIZES.length; b++) { const v = K.v[b][i]; if (v > 0) { volume += v * area; biggest = Math.max(biggest, SIZES[b]); } }
    return { volume, biggest };
  }
}
