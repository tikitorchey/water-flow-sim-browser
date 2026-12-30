// 広い範囲（山脈）を粗いマスで解く計算。1マス100〜200 m、1回に数十〜百年進め、数万年を回す。描画にもブラウザにも依存しない。
// 単位は m と暦の年。高さは「岩盤の高さ + 堆積物の厚さ」。堆積物は、風化してできた土と、川が運んで積もらせた砂礫を同じ入れ物で持つ。
//
// 雨と山の計算（upland.js）の上に作る。upland.js の川は削るだけだったので、運んだ土砂が積もらなかった。
// ここでは、川が「岩を削る」「堆積物を巻き上げる」「運んでいる土砂を沈める」の3つを、全マス同じ式で同時に解く。
// 運びきれない所には自然に積もるので、扇状地、湖の埋まり方、谷底の堆積が、それぞれの処理なしで出る。
//
// 書いてある法則（全マス同じ）
//   1. 雨水は低い方へ流れ、集まる。くぼ地は水で満ちてから、いちばん低い縁を越えて流れ出る（upland.js のまま）。
//   2. 川は、流れの強さ K A^m S^n に応じて、堆積物を巻き上げ、むき出しの岩を削る。堆積物が厚いほど、下の岩は守られる。
//   3. 川が運んでいる土砂は、濃さに比例して沈む。濃さは「運んでいる土砂 ÷ 流れている水」。
//   4. 湖（くぼ地を満たした水の下）では、流れ込んだ土砂は湖の水面の高さまで沈む。満ちれば先へ運ばれる。
//   5. 岩は風化して土になる。速さは岩の種類で決まり、土が厚いほど遅い。土はずり落ちる（upland.js のまま）。
//   6. 地面は場所ごとの速さで隆起する。流れ出し口（海や大きな川）の高さは時間で変えられる。
//
// 使っている式
//   巻き上げと削り : SPACE（Shobe, Tucker & Barnhart, 2017）。
//                    堆積物の巻き上げ Es = Ks A^m S^n (1 − e^(−H/H*))、岩の削れ Er = Kr A^m S^n e^(−H/H*)（H は堆積物の厚さ）
//   沈む速さ       : D = V Qs / Q（Davy & Lague, 2009）。V = G × 雨の流出量。G は沈みやすさ（Yuan et al., 2019 の G）
//   解き方         : 上流から順に、そのマスから出ていく土砂 Qs を、沈む分も含めて陰に解く
//                    Qs_out = (Qs_in + 生まれた土砂 × マスの面積) / (1 + G × マスの面積 / 集水面積)
//   岩の削れにくさ : 地層モデル（strata.js）の引張強度の2乗に比例（Sklar & Dietrich, 2004。bedrock.js の砂利の欠け方と同じ）
//   風化           : 地層モデルの岩の種類ごとの「むき出しの岩が1年に下がる速さ」× exp(−土の厚さ / 0.5 m)（Heimsath et al., 1997）

import { weatheringOf } from './slopes.js';
import { hydraulics, Upland } from './upland.js';

export { hydraulics };

export class Range extends Upland {
  /**
   * @param {object} o upland.js の Upland の設定に加えて
   * @param {import('./strata.js').Strata} [o.strata] 地層モデル。位置は m で引く（dx = 1 の地層）。省くと岩は一様
   * @param {number} [o.reference] 削れにくさ1の岩の引張強度（Pa）。K はこの岩の値
   * @param {number|ArrayLike<number>} o.uplift 隆起の速さ（m/年）。マスごとの配列でもよい
   * @param {number|((t:number) => number)} [o.base] 流れ出し口の高さ（m）。時間（年）の関数にすると、海面の上下などを表せる
   * @param {number} [o.loose] 堆積物は岩より何倍巻き上げやすいか（Ks / Kr）
   * @param {number} [o.cover] 堆積物が岩を守る厚さ H*（m）
   * @param {number} [o.settle] 沈みやすさ G（無次元）
   * @param {number} [o.fines] 削れた岩のうち、泥として沈まずに流れ去る割合
   * @param {number} [o.depth] 風化の効きが 1/e になる土の厚さ（m）
   * @param {number} [o.iterations] 高さを陰に解くくり返しの回数
   */
  constructor({ strata = null, reference = 2e6, uplift = 0, base = null, loose = 10, cover = 1, settle = 1, fines = 0.2, depth = 0.5, iterations = 3, ...rest }) {
    const size = rest.nx * rest.ny;
    super({ ...rest, uplift: 0, weathering: { rate: 0, depth } });
    Object.assign(this, { strata, reference, base, loose, cover, settle, fines });
    this.rise = typeof uplift === 'number' ? new Float64Array(size).fill(uplift) : Float64Array.from(uplift);
    this.production = new Float64Array(size); // 土の厚さ0のときの風化の速さ（m/年）
    this.flux = new Float64Array(size); // マスから出ていく土砂（m³/年）
    this.intake = new Float64Array(size); // マスへ流れ込む土砂（m³/年）
    this.top = new Float64Array(size); // 流れ込むマスのうち、いちばん高いマスの高さ
    this.extra = new Float64Array(size); // 外から入れる土砂（m³/年）。細かいマスの計算が返す土砂など（nest.js）
    this.guess = new Float64Array(size); // 陰に解くときの、新しい高さの見積もり
    this.iterations = iterations;
    this.frozen = new Uint8Array(size); // 高さを外の計算が決めるマス。ここでは削らず、積もらせず、風化もずり落ちもさせない
    this.handed = 0; // 外の計算のマスへずり落ちた土（m³、累計）
    this.deposited = 0; this.eroded = 0; // 積もった体積と、削れた体積（m³、累計）
    this.rocks();
    this.levels();
  }

  /** マス番号 i の岩盤の上面の岩の種類 */
  rockOf(i) {
    if (!this.strata) return null;
    const { nx, dx } = this;
    return this.strata.rockAt((i % nx + 0.5) * dx, (((i / nx) | 0) + 0.5) * dx, this.z[i] - this.soil[i] - 0.01);
  }

  /** 岩盤の上面の岩から、削れにくさと風化の速さを決める */
  rocks() {
    const { hardness, production, reference } = this;
    for (let i = 0; i < hardness.length; i++) {
      const r = this.rockOf(i);
      hardness[i] = r ? (r.tensile / reference) ** 2 : 1;
      production[i] = r ? weatheringOf(r) : 3e-4;
    }
  }

  /** 流れ出し口の高さを、今の時刻の値にする */
  levels() {
    if (this.base == null) return;
    const h = typeof this.base === 'function' ? this.base(this.time) : this.base, { z, soil, fixed } = this;
    for (let i = 0; i < z.length; i++) if (fixed[i]) { z[i] = h; soil[i] = 0; }
  }

  /**
   * 川が削り、運び、積もらせる。
   * 削る速さは高さの差に比例するので、1回に長い時間を進めると、先に下がった下流の高さを見ないぶん削りすぎ・削り足りなくなる。
   * そこで高さを陰に解く（Braun & Willett, 2013 の考え方を、運ぶ・積もるを含む形に広げた Yuan et al., 2019 と同じ）。
   *   1. 下流から順に、流れていく先の新しい高さを使って、自分の新しい高さを解く（流れ込む土砂は前の見積もり）
   *   2. 上流から順に、その高さで生まれる土砂と沈む土砂を数え直す
   * を数回くり返し、最後に上流から順に、土砂の収支がちょうど閉じる形で高さを書き換える。
   */
  transport(dt) {
    const { z, guess, iterations } = this;
    guess.set(z);
    this.intake.set(this.extra);
    this.carry(dt, false); // 流れ込む土砂の最初の見積もり（今の高さで）
    for (let k = 0; k < iterations; k++) {
      this.settleHeights(dt);
      this.carry(dt, false);
    }
    this.carry(dt, true);
  }

  /** 削る速さの係数。流れの強さ K A^m S^n を「高さの差 × 係数」と見たときの係数（1/年）。高さの差がなければ 0 */
  rate(i, gap) {
    const { K, m, n, area, slope } = this;
    return gap > 0 && slope[i] > 0 ? (K * area[i] ** m * slope[i] ** n) / gap : 0;
  }

  /** マス i の流れていく先の高さ（2つの先を、流す割合で重みづけ） */
  below(i, h) { const s = this.share[i]; return h[this.first[i]] * (1 - s) + h[this.second[i]] * s; }

  /** 1. 下流から順に、新しい高さを解く */
  settleHeights(dt) {
    const { z, soil, order, guess, intake, hardness, filled, fixed, frozen, first, dx, loose, cover, settle, fines, area } = this, cell = dx * dx;
    for (const i of order) {
      if (fixed[i] || frozen[i] || first[i] < 0 || filled[i] > z[i] + 1e-3) continue;
      const k = this.rate(i, z[i] - this.below(i, z));
      if (k === 0) continue;
      const sh = Math.exp(-soil[i] / cover), c = (settle * cell) / area[i];
      const made = loose * (1 - sh) + ((1 - fines) * sh) / hardness[i], total = loose * (1 - sh) + sh / hardness[i];
      const g = k * (total - (c * made) / (1 + c)), q = (c * intake[i]) / (cell * (1 + c));
      const zr = this.below(i, guess);
      guess[i] = Math.max(zr, (z[i] + dt * g * zr + dt * q) / (1 + dt * g));
    }
  }

  /**
   * 2. 上流から順に、生まれる土砂・沈む土砂・出ていく土砂を数える。apply なら高さと堆積物を書き換える。
   * 削る速さは、見積もった新しい高さの差で決める
   */
  carry(dt, apply) {
    const { z, soil, order, guess, intake, extra, hardness, filled, fixed, frozen, first, second, share, flux, top, dx, loose, cover, settle, fines, area } = this;
    const cell = dx * dx;
    intake.set(extra);
    if (apply) top.fill(-Infinity);
    for (let o = order.length - 1; o >= 0; o--) {
      const i = order[o], a = first[i], b = second[i], zi = z[i], qin = intake[i];
      let out;
      if (fixed[i] || a < 0) { // 流れ出し口と、流れていく先のないマス
        if (apply) { this.gone += qin * dt; flux[i] = 0; }
        continue;
      }
      if (frozen[i]) out = 0; // 外の計算が受け持つマスは、入った土砂を受け取る（intake に残る）。そこから出る土砂は外の計算が extra で渡す
      else if (filled[i] > zi + 1e-3) { // 湖の底。流れ込んだ土砂は、湖の水面の高さまで沈む
        const laid = Math.min(qin * dt, (filled[i] - zi) * cell);
        out = qin - laid / dt;
        if (apply) { z[i] += laid / cell; soil[i] += laid / cell; this.deposited += laid; }
      } else {
        const H = soil[i], sh = Math.exp(-H / cover), c = (settle * cell) / area[i];
        const power = this.rate(i, zi - this.below(i, z)) * Math.max(0, guess[i] - this.below(i, guess));
        let es = loose * power * (1 - sh), er = (power / hardness[i]) * sh;
        out = (qin + (es + (1 - fines) * er) * cell) / (1 + c);
        if (es * dt > H + (c / cell) * out * dt) { // 巻き上げられるのは、積もっている分と、この間に積もる分まで
          es = H / dt + (c / cell) * (qin + (1 - fines) * er * cell) / (1 + c);
          es = Math.min(es, loose * power * (1 - sh));
          out = (qin + (es + (1 - fines) * er) * cell) / (1 + c);
        }
        if (apply) {
          let sed = ((c / cell) * out - es) * dt; // 堆積物の厚さの変化
          let rise = sed - er * dt; // 地面が上がる量（負なら下がる）
          // 積もりすぎない: 流れ込むマスの高さを超えては積もらない。超える分は先へ運ぶ
          if (rise > 0 && top[i] > -Infinity) {
            const most = Math.max(0, top[i] - zi);
            if (rise > most) { out += ((rise - most) * cell) / dt; sed -= rise - most; rise = most; }
          }
          soil[i] = Math.max(0, H + sed);
          z[i] = zi + rise;
          this.gone += fines * er * dt * cell;
          if (rise > 0) this.deposited += rise * cell; else this.eroded -= rise * cell;
        }
      }
      if (apply) {
        flux[i] = out;
        if (zi > top[a]) top[a] = zi;
        if (share[i] > 0 && zi > top[b]) top[b] = zi;
      }
      const s = share[i];
      intake[a] += out * (1 - s); intake[b] += out * s;
    }
  }

  /** 岩を土に変える。速さは岩の種類で決まる。高さは変わらない */
  weather(dt) {
    const { depth } = this.weathering, { soil, fixed, frozen, production } = this;
    for (let i = 0; i < soil.length; i++) if (!fixed[i] && !frozen[i]) soil[i] = depth * Math.log(Math.exp(soil[i] / depth) + (production[i] * dt) / depth);
  }

  step(dt) {
    const { z, fixed, frozen, rise, dx } = this, cell = dx * dx;
    for (let i = 0; i < z.length; i++) if (!fixed[i] && !frozen[i]) { z[i] += rise[i] * dt; this.lifted += rise[i] * dt * cell; }
    this.levels();
    this.route();
    this.transport(dt);
    this.weather(dt);
    if (this.frozen.some((v) => v)) this.slideFrozen(dt); else this.slide(dt);
    this.rocks();
    this.time += dt;
  }

  /** 外の計算が受け持つマスの高さを変えずに、ずり落ちを解く。そのマスとやりとりした土は handed に数える */
  slideFrozen(dt) {
    const { z, soil, frozen } = this, keepZ = new Float64Array(z.length), keepS = new Float64Array(z.length);
    keepZ.set(z); keepS.set(soil);
    this.slide(dt);
    for (let i = 0; i < z.length; i++) if (frozen[i]) { this.handed += (z[i] - keepZ[i]) * this.dx ** 2; z[i] = keepZ[i]; soil[i] = keepS[i]; }
  }

  /** 堆積物の総体積（m³） */
  stored() { return this.soil.reduce((a, b) => a + b, 0) * this.dx ** 2; }
}

