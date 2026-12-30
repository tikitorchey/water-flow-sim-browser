// 地層モデル。岩の種類ごとの性質と、地層の並び・傾きをまとめて持つ。
// 岩を削る・崩す・欠く計算（bedrock.js、walls.js、falls.js、slopes.js）は、どれもここから岩の性質を引く。
//
// 持っているもの
//   岩の種類   : 割れ目のない岩の引張強度、割れ目の少なさ（GSI）、Hoek–Brown の岩の定数 mi、重さ、
//                崩れたときにどの粒になるか、風化のしやすさ、割れ目の間隔（塊の大きさ）と面の摩擦（DEFAULTS）
//   地層の並び : 下から順に [岩の種類, 厚さ（m）]。いちばん下の層の下面の高さ base は、原点 (0, 0) での値
//   層の傾き   : dip = [東向きの勾配, 南向きの勾配]（m/m）。層の境は、高さ base + 東西の距離 × dip[0] + 南北の距離 × dip[1] の面
//                （y が大きいほど南＝谷の下流）。dip[1] が正なら、層は下流ほど高い（上流へ向かって沈む）
//
// 使っている式
//   岩の塊の強さ: Hoek, Carranza-Torres & Corkum (2002)。割れ目の多さを GSI（0〜100）で表す。一軸圧縮強度は引張強度の10倍とする
//   ひさしの折れ: 長さ L、厚さ H の片持ちの岩の根元の引張応力 3γL²/H が、岩の塊の引張強度を超えたら折れる（Thorne & Tovey, 1981）

/**
 * 割れ目のある岩の塊の強さ（Hoek et al., 2002）。tensile は割れ目のない岩の引張強度（Pa）。
 * 斜面の高さ height（m）は、モール・クーロンの粘着力と摩擦角に直すときの、拘束圧の範囲を決める。
 * @returns {{tension:number, cohesion:number, friction:number}} 引張強度と粘着力は Pa、摩擦角はラジアン
 */
export function rockMass({ tensile, gsi = 50, mi = 10, ratio = 10, height = 20, weight = 26 }) {
  const ci = ratio * tensile;
  const s = Math.exp((gsi - 100) / 9), mb = mi * Math.exp((gsi - 100) / 28), a = 0.5 + (Math.exp(-gsi / 15) - Math.exp(-20 / 3)) / 6;
  const ab = (1 + a) * (2 + a);
  const cm = (ci * (mb + 4 * s - a * (mb - 8 * s)) * (mb / 4 + s) ** (a - 1)) / (2 * ab); // 岩の塊全体の強さ
  const most = cm * 0.72 * (cm / (weight * 1e3 * height)) ** -0.91; // 斜面で考える最大の拘束圧
  const n3 = most / ci, base = (s + mb * n3) ** (a - 1), k = 6 * a * mb * base;
  return {
    tension: (s * ci) / mb,
    friction: Math.asin(k / (2 * ab + k)),
    cohesion: (ci * ((1 + 2 * a) * s + (1 - a) * mb * n3) * base) / (ab * Math.sqrt(1 + k / ab)),
  };
}

/** 長さ length（m）にえぐれた、厚さ height（m）の岩のひさしが折れるか。tension は Pa、weight は kN/m³ */
export const overhang = (tension, height, weight = 26) => Math.sqrt((tension * height) / (3 * weight * 1e3));


/**
 * 岩の種類が持つ性質と、その初期値。場面ごとに岩の種類を作り、足りない値はここで埋める。
 *   tensile: 割れ目のない岩の引張強度（Pa）。必ず決める
 *   gsi: 割れ目の少なさ（0〜100）。100 は割れ目のない岩、25 は割れ目だらけ
 *   mi: Hoek–Brown の岩の種類の定数（Hoek, 2007 の表では泥岩 4±2、砂岩 17±4、花崗岩 32±3）
 *   weight: 重さ（kN/m³）
 *   rubble: 崩れた岩がなる粒の割合（場面の粒の並びの順）。null なら崩す計算の決まり（砂利5・砂3・泥2）
 *   weathering: 風化のしやすさ。むき出しの岩の面が1年に下がる速さ（m/年）。null なら引張強度から決める（slopes.js の weatheringOf）
 *   regolith: 風化した岩がなる粒の割合（場面の粒の並びの順）。null なら斜面の計算の決まり
 *   joints: 割れ目（縦の節理）の間隔（m）。岩が割れてできる塊の、横の長さ
 *   beds: 層理（横の割れ目）の間隔（m）。塊の高さ
 *   friction: 割れ目の面の摩擦角（度）。塊が割れ目の面をすべるときの引っかかり
 * 岩の種類はただのオブジェクトなので、ほかの計算が要る性質は、あとから足せる
 */
export const DEFAULTS = { gsi: 50, mi: 10, weight: 26, rubble: null, weathering: null, regolith: null, joints: 1, beds: 0.5, friction: 35 };

export class Strata {
  /**
   * @param {object} o
   * @param {Record<string, object>} o.rocks 岩の種類。足りない値は DEFAULTS で埋める
   * @param {[string, number][]} o.layers 下から順に [岩の種類, 厚さ（m）]。最後の層は上へ無限に続く
   * @param {number} [o.base] いちばん下の層の下面の高さ（m、原点で）。それより下は、いちばん下の層の岩
   * @param {[number, number]} [o.dip] 層の傾き [東向き, 南向き]（m/m）
   * @param {number} [o.dx] マスの大きさ（m）。rockAt にマスの番号を渡すため
   * @param {[number, number]} [o.origin] マス (0, 0) の位置（m）。広い範囲の一部を細かいマスで解くとき、同じ地層を共有するため
   */
  constructor({ rocks, layers, base = 0, dip = [0, 0], dx = 1, origin = [0, 0] }) {
    this.rocks = Object.fromEntries(Object.entries(rocks).map(([id, r]) => [id, { id, ...DEFAULTS, ...r }]));
    this.dip = dip;
    this.dx = dx;
    this.origin = origin;
    this.list = layers.map(([id]) => {
      const r = this.rocks[id];
      if (!r) throw new Error(`岩の種類がない: ${id}`);
      return r;
    });
    this.tops = []; // 各層の上面の高さ（原点で）
    let z = base;
    for (const [, thick] of layers) this.tops.push((z += thick));
    this.masses = new Map();
  }

  /** 岩の種類が1つだけの地層 */
  static uniform(rock) { return new Strata({ rocks: { only: rock }, layers: [['only', 1]] }); }

  /**
   * 高さで岩の強さだけを決める、前からの書き方 strength(x, y, z)（Pa）を地層モデルに直す。
   * 強さの値ごとに岩の種類を1つ作り、ほかの性質は same で決める
   */
  static from(strength, same = {}) {
    if (strength instanceof Strata) return strength;
    const s = Object.create(Strata.prototype);
    s.dip = [0, 0]; s.dx = 1; s.masses = new Map();
    const kinds = new Map();
    s.rocks = {};
    const kind = (t) => {
      let r = kinds.get(t);
      if (!r) { r = { id: `t${t}`, ...DEFAULTS, ...same, tensile: t }; kinds.set(t, r); s.rocks[r.id] = r; }
      return r;
    };
    const f = typeof strength === 'function' ? strength : () => strength;
    s.rockAt = (x, y, z) => kind(f(x, y, z));
    return s;
  }

  /**
   * 同じ地層を、別のマスの大きさ dx（m）と原点 origin（m）で引く地層モデル。岩の種類と層の並びは共有する。
   * 広い範囲を粗いマスで、その一部を細かいマスで解くとき、両方が同じ地層を見るために使う
   */
  view(dx, origin = [0, 0]) {
    const v = Object.create(Strata.prototype);
    Object.assign(v, this, { dx, origin, masses: this.masses });
    return v;
  }

  /** 原点のずれによる、層の境の高さのずれ（m） */
  get offset() { return (this.origin?.[0] ?? 0) * this.dip[0] + (this.origin?.[1] ?? 0) * this.dip[1]; }

  /** マス (x, y) の高さ z（m）にある岩の種類 */
  rockAt(x, y, z) {
    const at = z - (x * this.dip[0] + y * this.dip[1]) * this.dx - this.offset, tops = this.tops, n = tops.length;
    for (let k = 0; k < n - 1; k++) if (at < tops[k]) return this.list[k];
    return this.list[n - 1];
  }

  /** マス (x, y) の柱での各層 [岩の種類, 下面, 上面]（m）。いちばん下と上の層は、それぞれ下と上へ無限に続く */
  column(x, y) {
    const shift = (x * this.dip[0] + y * this.dip[1]) * this.dx + this.offset;
    return this.list.map((r, k) => [r, k === 0 ? -Infinity : this.tops[k - 1] + shift, k === this.list.length - 1 ? Infinity : this.tops[k] + shift]);
  }

  /** 割れ目のない岩の引張強度（Pa） */
  tensile(x, y, z) { return this.rockAt(x, y, z).tensile; }

  /** 岩の塊の強さ（walls.js の rockMass）。岩の種類ごとに1回だけ計算する */
  mass(rock) {
    let p = this.masses.get(rock);
    if (!p) { p = rockMass({ tensile: rock.tensile, gsi: rock.gsi, mi: rock.mi, weight: rock.weight }); this.masses.set(rock, p); }
    return p;
  }

  /** マス (x, y) の柱の、高さ lo から hi までを n 段に分けた平均。f(岩の種類) を平均する */
  average(x, y, lo, hi, f, n = 4) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += f(this.rockAt(x, y, lo + ((k + 0.5) / n) * (hi - lo)));
    return sum / n;
  }
}
