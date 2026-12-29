// 水・土砂・岩をつないだ計算の基盤。単位は SI。
//
// 水（water.js）と土砂（sediment.js）の上に、岩を変える計算（岩の削れ、滝、谷の壁、斜面と雨）を「登録」して動かす。
// 基盤が1か所で持つもの
//   1. 地層モデル（strata.js）。岩の性質は、どの計算もここから引く
//   2. 岩の時計。岩は土砂よりさらに haste 倍速く変える。1回に岩が下がりすぎるときは、早回しを自動で緩める（slowed）
//   3. 岩の高さの書き換え。欠けた岩を水の中の粒にする lower と、崩れた岩を川底に積もらせる deliver
//   4. 粒の収支。土砂の収支に、各計算が岩から生んだ粒と、早回しの間に川が運び去ったとみなした粒を足す
//   5. 暦の時計。水の計算はいつも洪水を流している。実際の川が洪水を流すのは1年のうち flood の割合だけなので、
//      洪水の時間 ÷ flood が暦の時間になる（洪水の割合、Paola et al., 1992。実際の川で中央値 0.1、Hayden et al., 2021）。
//      川・滝・塊のはがれ・大岩の転がりは洪水の時間で、雨と風化（slopes.js、乾いた大岩）は暦の時間で動く
// 登録した計算は、土砂を動かすたびに登録した順に1回ずつ動く。各計算は act(dt) を持ち、
// 粒の収支のために made（岩から生んだ粒）と away（運び去ったとみなした粒）を粒ごとの配列で持つ。
// 前の回に岩をいちばん速く下げた速さ（m/秒、早回し前）を fastest に置くと、早回しを緩めるときに使われる。

import { Strata } from './strata.js';

export class World {
  /**
   * @param {import('./sediment.js').Sediment} sediment
   * @param {object} o
   * @param {Strata|number|((x:number, y:number, z:number) => number)} o.strata 地層モデル。数か関数なら、高さで強さだけを決める前からの書き方
   * @param {number} [o.haste] 岩を変える速さの、土砂に対するさらなる早回し
   * @param {number} [o.most] 1回に岩を下げる深さの上限（m）。超えそうなときは早回しを自動で下げる
   * @param {number} [o.flood] 洪水の割合。1年のうち、川が水の計算の洪水を流している時間の割合（0〜1）。1 なら洪水が一年中続く（0.0.8 まで）
   */
  constructor(sediment, { strata, haste = 1, most = 0.02, flood = 1 }) {
    if (!(flood > 0 && flood <= 1)) throw new Error('洪水の割合は 0 より大きく 1 以下');
    Object.assign(this, { sediment, water: sediment.water, haste, most, flood });
    this.strata = Strata.from(strata);
    this.time = 0; // 岩にとっての経過時間（秒、早回し後）
    this.slowed = 1; // 直近の回で、早回しを何分の1にしたか
    this.processes = [];
    sediment.hooks.push((dt) => { for (const p of this.processes) p.act(dt); });
  }

  /** 計算を登録する。登録した順に動く */
  add(p) { this.processes.push(p); return p; }

  /** マス番号 i の、高さ z にある岩の種類 */
  rockAt(i, z) { const st = this.water.stride; return this.strata.rockAt((i % st) - 2, ((i / st) | 0) - 2, z); }

  /** 水の時間 dt の間に、岩にとって進む時間（秒、洪水の時間） */
  span(dt) { return dt * this.haste * this.sediment.haste * this.slowed; }

  /** 水の時間 dt の間に進む暦の時間（秒）。洪水と洪水の間の時間も含む。雨と風化はこの時計で動く */
  calendar(dt) { return this.span(dt) / this.flood; }

  /** 暦の経過時間（秒） */
  get date() { return this.time / this.flood; }

  /**
   * この回の早回しを決め、岩の時計を進める。deepest は、早回しを緩めないときにこの回で岩がいちばん深く下がる量（m）。
   * 登録した計算が前の回に記録した fastest も含める。戻り値は、下げる量に掛ける割合
   */
  pace(deepest, dt) {
    for (const p of this.processes) if (p.fastest) deepest = Math.max(deepest, p.fastest * dt * this.haste * this.sediment.haste);
    const scale = deepest > this.most ? this.most / deepest : 1;
    this.slowed = scale;
    this.time += dt * this.haste * this.sediment.haste * scale;
    return scale;
  }

  /**
   * マス into の水に、欠けた岩 depth（体積 ÷ マスの面積）を粒として入れる。mix は粒ごとの割合。
   * 岩の高さは呼ぶ側が下げる（下げるマスと粒が入るマスが違うことがある）。by は収支を数える計算
   */
  chips(into, depth, mix, by) {
    const s = this.sediment, area = this.water.dx ** 2;
    for (let m = 0; m < mix.length; m++) { s.load[m][into] += (depth * mix[m]) / s.haste; by.made[m] += depth * mix[m] * area; }
  }

  /**
   * 崩れた岩と土 amounts（粒ごとの体積 ÷ マスの面積）を、spots [[マス, 重み]] の川底に積もらせる。
   * 岩は土砂より haste 倍速く変わるので、崩れも haste 倍の頻度で起きる。そのまま全部を川に入れると、
   * 川が受け取る土砂は実際の haste 倍になり、川底を埋めてしまう。そこで、土砂の時間に見合う 1/haste だけを積もらせ、
   * 残りは、早回しで飛ばした時間の間に川が運び去ったとみなす（away）。by は収支を数える計算。
   * fresh が false なら、岩から今生まれた粒ではない（斜面の土など、すでに made に数えた粒）
   */
  deliver(spots, amounts, by, fresh = true) {
    const s = this.sediment, area = this.water.dx ** 2, keep = 1 / Math.max(1, this.haste * this.slowed);
    let total = 0;
    for (const [, weight] of spots) total += weight;
    for (let m = 0; m < amounts.length; m++) {
      if (fresh) by.made[m] += amounts[m] * area;
      const stay = total > 0 ? amounts[m] * keep : 0;
      by.away[m] += (amounts[m] - stay) * area;
      if (stay > 0) for (const [i, weight] of spots) s.deep[m][i] += (stay * weight) / total;
    }
    for (const [i] of spots) s.settle(i);
  }

  /**
   * 粒ごとの収支（m³）。土砂の収支（bed: 積もっている、water: 水の中、out: 出た、fed: 送った）に、
   * made: 岩から生まれた、away: 運び去ったとみなした（out に含む）、worn: 欠けて減った砂利、gained: 欠けて生まれた粒 を足す。
   * bed + water + out = fed + made + gained − worn
   */
  ledger() {
    return this.sediment.ledger().map((l, k) => {
      let made = 0, away = 0, worn = 0, gained = 0;
      for (const p of this.processes) { made += p.made?.[k] ?? 0; away += p.away?.[k] ?? 0; worn += p.worn?.[k] ?? 0; gained += p.gained?.[k] ?? 0; }
      return { ...l, out: l.out + away, made, away, worn, gained };
    });
  }
}
