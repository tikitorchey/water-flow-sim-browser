// 谷の壁の計算。水・土砂・岩をつないだ計算（sediment.js と bedrock.js）に重ねて使う。単位は SI（斜面の計算に渡す強さだけ kPa・kN/m³）。
//
// 書いてある法則
//   1. 川底近くを跳ねる砂利は、乱れで横にも揺さぶられ、壁の足元に当たって岩を欠く。
//      当たるのは、川底から砂利が跳ぶ高さまでの帯だけ。川底に積もった砂利は、壁を守らない。
//   2. 足元がえぐれて、上の岩がひさしとして持ちこたえられなくなると、岩は板状に折れて落ちる。
//   3. 落ちた岩は砂利・砂・泥になって川底に積もる。その後は土砂の計算が運ぶ。
//   4. ときどき谷全体の斜面の安全率を調べ、1を下回った塊を崩して流す（landslide.js と同じ計算）。
//   5. 岩の塊の強さは、割れ目の多さで、割れ目のない岩より弱くなる。
// 「谷が広がる」「砂利が多いと横に削れる」「崖が残る」という処理はない。
//
// 使っている式
//   壁に当たる勢い : 横のゆらぎの強さ 1.63 u*（Nezu & Nakagawa, 1993）。跳ねる砂利の速さと高さは Sklar & Dietrich (2004)。
//                    導き方は bedrock.js の side の所。欠ける体積は、川底と同じく chip（rock.js）
//   ひさしの折れ   : 長さ L、厚さ H の片持ちの岩の根元の引張応力 3γL²/H が、岩の塊の引張強度を超えたら折れる
//                    （岸の片持ち崩れ、Thorne & Tovey, 1981）
//   岩の塊の強さ   : Hoek–Brown の式（Hoek, Carranza-Torres & Corkum, 2002）。割れ目の多さを GSI（0〜100）で表す。
//                    一軸圧縮強度は引張強度の10倍とする
//   大きな崩れ     : 簡易 Bishop 法の3次元版（landslide.js）。地下水面は、川の水面から谷の地下へ広がった高さ

import { chip } from './rock.js';
import { Hillside } from './landslide.js';
import { DRY } from './water.js';

const YEAR = 3.156e7;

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

export class Walls {
  /**
   * @param {import('./bedrock.js').Bedrock} bedrock
   * @param {object} o
   * @param {number} [o.gsi] 岩の割れ目の少なさ（0〜100）。100 は割れ目のない岩、25 は割れ目だらけ
   * @param {number} [o.mi] Hoek–Brown の岩の種類の定数。泥岩 4〜9、砂岩 13〜21
   * @param {number} [o.weight] 岩の重さ（kN/m³）
   * @param {number[]} [o.rubble] 落ちた岩が、どの粒にどれだけなるか
   * @param {boolean} [o.slides] 大きな斜面の崩れを調べるか
   * @param {number} [o.every] 大きな崩れを調べる間隔（岩にとっての秒）
   */
  constructor(bedrock, { gsi = 50, mi = 10, weight = 26, rubble, slides = true, every = 0.5 * YEAR, tries = 500, refine = 30 } = {}) {
    Object.assign(this, { bedrock, gsi, mi, weight, slides, every, tries, refine });
    const s = bedrock.sediment, w = s.water, n = s.grains.length;
    this.rubble = rubble ?? s.grains.map((_, k) => [0.5, 0.3, 0.2][k] ?? 0);
    this.notch = new Float64Array(w.size); // 足元がえぐれた奥行き（m）
    this.foot = new Float64Array(w.size); // えぐっている流れの川底の高さ（m）
    this.by = new Int32Array(w.size).fill(-1); // えぐっている流れのマス
    this.made = s.grains.map(() => 0); // 壁と斜面から生まれた粒（m³）
    this.away = s.grains.map(() => 0); // 崩れた岩と土のうち、早回しの間に川が運び去ったとみなした粒（m³）
    this.chipped = 0; // 足元で欠けた岩（m³）
    this.fallen = 0; // 板状に落ちた岩（m³）
    this.falls = 0; // 落ちた回数
    this.slid = 0; // 大きく崩れた岩と土（m³、崩れる前）
    this.slips = []; // 大きな崩れの記録 {time, volume, factor}
    this.last = 0;
    this.cache = new Map();
    this.touched = [];
    this.mark = new Uint8Array(w.size);
    this.n = n;
    s.hooks.push((dt) => this.act(dt));
  }

  /** 割れ目のない岩の引張強度 tensile（Pa）の岩の、塊としての強さ */
  props(tensile) {
    let p = this.cache.get(tensile);
    if (!p) { p = rockMass({ tensile, gsi: this.gsi, mi: this.mi, weight: this.weight }); this.cache.set(tensile, p); }
    return p;
  }

  act(dt) {
    const B = this.bedrock, s = B.sediment, w = s.water, { h, hu, hv, z, row, dx, nx, ny, stride } = w;
    const time = dt * B.haste * s.haste * B.slowed, area = dx * dx, fine = B.debris, n = this.n;
    if (time > 0) {
      for (let y = 0; y < ny; y++) {
        for (let x = row.lo[y], i = w.at(x, y); x <= row.hi[y]; x++, i++) {
          const power = B.side[i];
          if (power === 0 || h[i] <= DRY || s.outlets.has(i)) continue;
          const qx = s.qx[i], qy = s.qy[i], q2 = qx * qx + qy * qy;
          if (q2 === 0) continue;
          const band = Math.min(B.band[i], h[i]);
          for (let d = 0; d < 4; d++) {
            const a = x + (d === 0 ? 1 : d === 1 ? -1 : 0), b = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
            if (a < 0 || a >= nx || b < 0 || b >= ny) continue;
            const j = i + (d === 0 ? 1 : d === 1 ? -1 : d === 2 ? stride : -stride);
            const exposed = Math.min(s.rock[j] - z[i], band);
            if (exposed <= 0) continue;
            // 壁に沿って流れる成分だけが、壁をこする。正面から当たる段差（滝の壁など）はここでは扱わない
            const along = d < 2 ? (qy * qy) / q2 : (qx * qx) / q2;
            if (along === 0) continue;
            // えぐれは、その高さの帯にしかできない。川底が帯の高さより下がったり上がったりしたら、新しい帯でえぐり直す
            if (this.by[j] >= 0 && Math.abs(z[i] - this.foot[j]) > band) {
              const other = this.by[j];
              if (other !== i && h[other] > DRY && B.side[other] > 0) continue;
              this.notch[j] = 0;
            }
            const r = power * along * chip(B.strength(a, b, z[i] + exposed / 2)) * time;
            this.notch[j] += r;
            this.foot[j] = z[i]; this.by[j] = i;
            const v = (r * exposed) / dx; // 欠けた体積 ÷ マスの面積
            s.rock[j] -= v;
            this.chipped += v * area;
            for (let m = 0; m < n; m++) { s.load[m][i] += (v * fine[m]) / s.haste; this.made[m] += v * fine[m] * area; }
            if (!this.mark[j]) { this.mark[j] = 1; this.touched.push(j); }
          }
        }
      }
      for (const j of this.touched) { this.mark[j] = 0; s.settle(j); this.topple(j); }
      this.touched.length = 0;
    }
    if (this.slides && B.time - this.last >= this.every) { this.last = B.time; this.landslides(); }
  }

  /** えぐれが、上の岩が持ちこたえられる長さを超えたら、板状に落とす */
  topple(j) {
    const s = this.bedrock.sediment, w = s.water, at = this.by[j];
    if (at < 0 || this.notch[j] <= 0) return;
    const base = w.z[at], height = s.rock[j] - base;
    if (height <= 0) { this.notch[j] = 0; this.by[j] = -1; return; }
    const x = (j % w.stride) - 2, y = ((j / w.stride) | 0) - 2;
    // ひさしの強さは、厚さ方向に平均した岩の塊の引張強度
    let tension = 0;
    for (let k = 0; k < 5; k++) tension += this.props(this.bedrock.strength(x, y, base + ((k + 0.5) / 5) * height)).tension / 5;
    if (this.notch[j] < overhang(tension, height, this.weight)) return;
    const slab = Math.min(this.notch[j], w.dx), drop = Math.min(height, (slab * height) / w.dx);
    s.rock[j] -= drop;
    this.deliver([[at, drop]], this.rubble.map((m) => m * drop));
    this.fallen += drop * w.dx * w.dx;
    this.falls++;
    this.notch[j] = 0; this.by[j] = -1;
    s.settle(j); s.settle(at);
  }

  /** 谷全体の斜面を調べ、安全率が1を下回った塊を崩して流す */
  landslides(most = 3) {
    const B = this.bedrock, s = B.sediment, w = s.water, { nx, ny, dx } = w, size = nx * ny;
    if (!this.hill) {
      let low = Infinity;
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) low = Math.min(low, s.rock[w.at(x, y)]);
      const floor = new Float64Array(size).fill(low - 40), ground = new Float64Array(size);
      const props = (i, zz) => { const p = this.props(B.strength(i % nx, (i / nx) | 0, zz)); return p.pair ??= [p.cohesion / 1e3, Math.tan(p.friction)]; };
      this.hill = new Hillside({ nx, ny, dx, ground, rock: floor, earth: { cohesion: 0, friction: 35, weight: this.weight }, loose: { friction: 35, weight: 19 }, swell: 1 / s.solid, mass: props });
    }
    const hs = this.hill;
    hs.held = [];
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const k = y * nx + x, i = w.at(x, y);
        hs.z[k] = w.z[i]; hs.debris[k] = w.z[i] - s.rock[i];
        if (w.h[i] > 0.05) hs.held.push([k, w.z[i] + w.h[i]]);
      }
    }
    if (hs.held.length === 0) return;
    for (let k = 0; k < size; k++) hs.table[k] = Math.min(hs.table[k], hs.z[k]);
    hs.calm(0, 150);
    for (let round = 0; round < most; round++) {
      hs.safety.fill(9);
      const found = hs.search(this.tries, this.refine);
      if (!found || found.factor >= 1) return;
      this.release(found);
    }
  }

  /** 崩れた塊を地面から外して流し、止まった所に堆積物として置く */
  release(found) {
    const B = this.bedrock, s = B.sediment, w = s.water, hs = this.hill, { nx, ny, dx } = w, size = nx * ny, n = this.n, area = dx * dx;
    const z0 = Float64Array.from(hs.z), d0 = Float64Array.from(hs.debris);
    const volume = hs.release(found.sphere);
    const z1 = Float64Array.from(hs.z);
    while (!hs.slide(5));
    const pool = new Float64Array(n);
    let total = 0;
    for (let k = 0; k < size; k++) {
      const x = k % nx, y = (k / nx) | 0, i = w.at(x, y), thick = z0[k] - z1[k];
      if (thick > 0) {
        const soft = d0[k] - hs.debris[k] + Math.max(0, hs.z[k] - z1[k]); // 崩れた中の堆積物（slide で足された分を除く）
        const loose = Math.min(thick, Math.max(0, soft)), all = w.z[i] - s.rock[i], share = all > 0 ? Math.min(1, loose / all) : 0;
        for (let m = 0; m < n; m++) {
          const a = s.top[m][i] * share, b = s.deep[m][i] * share;
          s.top[m][i] -= a; s.deep[m][i] -= b; pool[m] += a + b;
        }
        const rock = thick - loose;
        s.rock[i] -= rock;
        for (let m = 0; m < n; m++) { pool[m] += rock * this.rubble[m]; this.made[m] += rock * this.rubble[m] * area; }
        s.settle(i);
      }
    }
    const spots = [];
    for (let k = 0; k < size; k++) { const dep = hs.z[k] - z1[k]; if (dep > 0) spots.push([w.at(k % nx, (k / nx) | 0), dep]); }
    // 崩れた堆積物は made に数えずに戻すので、先に made から引いておく
    for (let m = 0; m < n; m++) this.made[m] -= pool[m] * area;
    this.deliver(spots, Array.from(pool));
    this.slid += volume;
    this.slips.push({ time: B.time, volume, factor: found.factor });
  }

  /**
   * 崩れた岩と土 amounts（粒ごとの体積 ÷ マスの面積）を、spots [[マス, 重み]] に積もらせる。
   * 岩は土砂より haste 倍速く変わるので、崩れも haste 倍の頻度で起きる。そのまま全部を川に入れると、
   * 川が受け取る土砂は実際の haste 倍になり、川底を埋めてしまう。そこで、土砂の時間に見合う 1/haste だけを積もらせ、
   * 残りは、早回しで飛ばした時間の間に川が運び去ったとみなす（away）。
   */
  deliver(spots, amounts) {
    const B = this.bedrock, s = B.sediment, area = s.water.dx ** 2, keep = 1 / Math.max(1, B.haste * B.slowed);
    let total = 0;
    for (const [, weight] of spots) total += weight;
    for (let m = 0; m < this.n; m++) {
      this.made[m] += amounts[m] * area;
      const stay = total > 0 ? amounts[m] * keep : 0;
      this.away[m] += (amounts[m] - stay) * area;
      if (stay > 0) for (const [i, weight] of spots) s.deep[m][i] += (stay * weight) / total;
    }
    for (const [i] of spots) s.settle(i);
  }

  /** 粒ごとの収支（m³）。岩盤の収支に、壁と斜面から生まれた粒と、運び去ったとみなした粒を足す */
  ledger() {
    return this.bedrock.ledger().map((l, k) => ({ ...l, made: l.made + this.made[k], out: l.out + this.away[k], away: this.away[k] }));
  }
}

