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
import { overhang } from './strata.js';
import { DRY } from './water.js';

const YEAR = 3.156e7;

export { overhang, rockMass } from './strata.js';

/** マス (x, y) の高さ lo から hi までの岩の種類を、4段に分けて拾う */
export const rocksOf = (St, x, y, lo, hi) => [0, 1, 2, 3].map((k) => St.rockAt(x, y, lo + ((k + 0.5) / 4) * (hi - lo)));

export class Walls {
  /**
   * @param {import('./bedrock.js').Bedrock} bedrock
   * @param {object} o
   * 割れ目の多さ（GSI）・岩の定数 mi・岩の重さ・落ちた岩がなる粒の割合は、地層モデル（strata.js）の岩の種類ごとの値を使う
   * @param {number} [o.weight] 大きな崩れで、岩の上に載った土の重さ（kN/m³）
   * @param {number[]} [o.rubble] 落ちた岩が、どの粒にどれだけなるか。岩の種類に rubble がないときに使う
   * @param {boolean} [o.slides] 大きな斜面の崩れを調べるか
   * @param {number} [o.every] 大きな崩れを調べる間隔（岩にとっての秒）
   */
  constructor(bedrock, { weight = 26, rubble, slides = true, every = 0.5 * YEAR, tries = 500, refine = 30 } = {}) {
    Object.assign(this, { bedrock, world: bedrock.world, weight, slides, every, tries, refine });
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
    this.touched = [];
    this.mark = new Uint8Array(w.size);
    this.n = n;
    this.world.add(this);
  }

  /** 岩の種類 rock が崩れたときになる粒の割合 */
  crumbs(rock) { return rock.rubble ?? this.rubble; }

  act(dt) {
    const B = this.bedrock, W = this.world, s = B.sediment, w = s.water, { h, z, row, dx, nx, ny, stride } = w;
    const time = W.span(dt), area = dx * dx, fine = B.debris;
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
            W.chips(i, v, fine, this);
            if (!this.mark[j]) { this.mark[j] = 1; this.touched.push(j); }
          }
        }
      }
      for (const j of this.touched) { this.mark[j] = 0; s.settle(j); this.topple(j); }
      this.touched.length = 0;
    }
    if (this.slides && W.time - this.last >= this.every) { this.last = W.time; this.landslides(); }
  }

  /** えぐれが、上の岩が持ちこたえられる長さを超えたら、板状に落とす */
  topple(j) {
    const s = this.bedrock.sediment, w = s.water, at = this.by[j];
    if (at < 0 || this.notch[j] <= 0) return;
    const base = w.z[at], height = s.rock[j] - base;
    if (height <= 0) { this.notch[j] = 0; this.by[j] = -1; return; }
    const x = (j % w.stride) - 2, y = ((j / w.stride) | 0) - 2, St = this.world.strata;
    // ひさしの強さと重さは、厚さ方向に平均した岩の塊の値
    let tension = 0;
    for (let k = 0; k < 5; k++) tension += St.mass(St.rockAt(x, y, base + ((k + 0.5) / 5) * height)).tension / 5;
    const weight = St.average(x, y, base, base + height, (r) => r.weight, 5);
    if (this.notch[j] < overhang(tension, height, weight)) return;
    const slab = Math.min(this.notch[j], w.dx), drop = Math.min(height, (slab * height) / w.dx);
    s.rock[j] -= drop;
    const big = this.world.boulders; // 大岩の計算（boulders.js）があれば、落ちた岩は割れ目の大きさの大岩になる
    if (big) big.receive([[at, 1]], drop, rocksOf(St, x, y, base, base + height), (spots, amounts) => this.deliver(spots, amounts));
    else this.deliver([[at, drop]], this.mixOf(x, y, base, base + height).map((m) => m * drop));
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
      const St = this.world.strata;
      const props = (i, zz) => { const p = St.mass(St.rockAt(i % nx, (i / nx) | 0, zz)); return p.pair ??= [p.cohesion / 1e3, Math.tan(p.friction)]; };
      this.hill = new Hillside({ nx, ny, dx, ground, rock: floor, earth: { cohesion: 0, friction: 35, weight: this.weight }, loose: { friction: 35, weight: 19 }, swell: 1 / s.solid, mass: props });
    }
    const hs = this.hill;
    hs.held = [];
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const k = y * nx + x, i = w.at(x, y);
        hs.z[k] = w.z[i]; hs.debris[k] = s.loose(i); // 大岩（boulders.js）は崩れても動かさない。重さは岩と同じとみなす
        if (w.h[i] > 0.05) hs.held.push([k, w.z[i] + w.h[i]]);
      }
    }
    if (hs.held.length === 0) return;
    for (let k = 0; k < size; k++) hs.table[k] = Math.min(hs.table[k], hs.z[k]);
    hs.calm(this.world.recharge ?? 0, 150); // 斜面と雨の計算（slopes.js）があれば、雨のしみ込みで地下水面が上がる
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
        const loose = Math.min(thick, Math.max(0, soft)), all = s.loose(i), share = all > 0 ? Math.min(1, loose / all) : 0;
        for (let m = 0; m < n; m++) {
          const a = s.top[m][i] * share, b = s.deep[m][i] * share;
          s.top[m][i] -= a; s.deep[m][i] -= b; pool[m] += a + b;
        }
        const rock = thick - loose, crumbs = this.mixOf(x, y, s.rock[i] - rock, s.rock[i]);
        s.rock[i] -= rock;
        for (let m = 0; m < n; m++) { pool[m] += rock * crumbs[m]; this.made[m] += rock * crumbs[m] * area; }
        s.settle(i);
      }
    }
    const spots = [];
    for (let k = 0; k < size; k++) { const dep = hs.z[k] - z1[k]; if (dep > 0) spots.push([w.at(k % nx, (k / nx) | 0), dep]); }
    // 崩れた堆積物は made に数えずに戻すので、先に made から引いておく
    for (let m = 0; m < n; m++) this.made[m] -= pool[m] * area;
    this.deliver(spots, Array.from(pool));
    this.slid += volume;
    this.slips.push({ time: this.world.time, volume, factor: found.factor });
  }

  /** マス (x, y) の高さ lo から hi までの岩が崩れたときになる粒の割合（厚さ方向の平均） */
  mixOf(x, y, lo, hi) {
    const St = this.world.strata, parts = [0, 1, 2, 3].map((k) => this.crumbs(St.rockAt(x, y, lo + ((k + 0.5) / 4) * (hi - lo))));
    if (parts.every((c) => c === parts[0])) return parts[0];
    return parts[0].map((_, m) => parts.reduce((a, c) => a + c[m], 0) / 4);
  }

  /** 崩れた岩と土 amounts（粒ごとの体積 ÷ マスの面積）を、spots [[マス, 重み]] に積もらせる（world.js の deliver） */
  deliver(spots, amounts) { this.world.deliver(spots, amounts, this); }

  /** 粒ごとの収支（m³）。基盤に登録したすべての計算の分を含む */
  ledger() { return this.world.ledger(); }
}
