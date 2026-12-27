// 水の流れの計算（浅水方程式）。単位はすべて SI（m, 秒）。描画にもブラウザにも依存しない。
//
// 1マスごとに 水深 h と、流量 hu・hv（水深×流速）を持ち、次の2つの法則を解く。
//   質量の保存:   水深の変化 = 入った水 − 出た水
//   運動量の保存: 流量の変化 = 流れが運ぶ勢い + 水面の傾きが押す力 − 川底の摩擦
// 「滝」「急流」「跳ね水」などの場合分けはない。
//
// 解き方
//   マスの境目の流束: HLL 法。波の速さから上流・下流の影響を決めるので、急流も段波も同じ式で扱える
//   川底の段差:       静水圧再構成（Audusse et al., 2004）。静かな湖が勝手に動き出さない
//   精度:             空間2次（minmod 制限つき MUSCL）、時間2次（Heun 法）
//   摩擦:             マニング則（乱れた流れ）＋ 粘性の摩擦 3νu/h（層流の薄い水膜の厳密解）。陰的に解く。
//                     深い川では粘性の項は無視できるほど小さく、数mmの水膜や水槽実験の縮尺でだけ効く

export const GRAVITY = 9.81;
/** これより浅いマスは乾いているとみなし、流速を0にする（m） */
export const DRY = 1e-6;
/** 水の動粘性係数（m²/s、20℃） */
export const VISCOSITY = 1e-6;
/** 計算領域の外側に置く仮のマスの数 */
const PAD = 2;

const minmod = (a, b) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

export class Water {
  /**
   * @param {object} o
   * @param {number} o.nx 横のマス数
   * @param {number} o.ny 縦のマス数
   * @param {number} o.dx 1マスの大きさ（m）
   * @param {ArrayLike<number>} o.bed 川底の高さ（m）。長さ nx*ny
   * @param {number} [o.manning] マニングの粗度係数（s/m^(1/3)）。自然の川で 0.03〜0.05 ほど
   * @param {number} [o.viscosity] 動粘性係数（m²/s）。0 にするとマニング則だけになる
   * @param {{west?:object, east?:object, north?:object, south?:object}} [o.edges]
   *   縁の条件。{type:'open'} 流れ出る / {type:'wall'} 壁 /
   *   {type:'fixed', depth?, flow?} 水深や、内向きの流量（m²/s）を決める。省くと open
   */
  constructor({ nx, ny, dx, bed, manning = 0.035, viscosity = VISCOSITY, edges = {}, cfl = 0.45 }) {
    Object.assign(this, { nx, ny, dx, manning, viscosity, cfl });
    this.edges = { west: { type: 'open' }, east: { type: 'open' }, north: { type: 'open' }, south: { type: 'open' }, ...edges };
    this.stride = nx + 2 * PAD;
    const size = (this.size = this.stride * (ny + 2 * PAD));
    for (const key of ['z', 'h', 'hu', 'hv', 'h0', 'hu0', 'hv0', 'dh', 'dhu', 'dhv', 'rain', 'fx', 'fy']) this[key] = new Float64Array(size);
    // fx・fy: 右・下のマスへ流れた水の累計（m²）。土砂を運ぶ計算が使い、使うたびに0へ戻す
    // 1列ぶんの作業用。左右の境目での水深・水面・流速
    const line = Math.max(nx, ny) + 2 * PAD;
    for (const key of ['hL', 'hR', 'eL', 'eR', 'uL', 'uR', 'vL', 'vR']) this[key] = new Float64Array(line);
    // 水のある範囲。row は各行の [左端, 右端]、col は各列の [上端, 下端]。乾いた所の計算を省くために使う
    this.row = { lo: new Int32Array(ny), hi: new Int32Array(ny) };
    this.col = { lo: new Int32Array(nx), hi: new Int32Array(nx) };
    this.time = 0;
    this.steps = 0;
    this.volumeIn = 0; // 水源から入った量（m³）
    this.volumeOut = 0; // 縁から出た正味の量（m³）
    this.setBed(bed);
  }

  /** 内側のマス (x, y) の配列上の位置 */
  at(x, y) { return (y + PAD) * this.stride + x + PAD; }

  setBed(bed) {
    for (let y = 0; y < this.ny; y++) for (let x = 0; x < this.nx; x++) this.z[this.at(x, y)] = bed[y * this.nx + x];
  }

  /** 水深（と流速）を関数で決める。(x, y) はマスの番号 */
  fill(depth, u = () => 0, v = () => 0) {
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const i = this.at(x, y), h = Math.max(0, depth(x, y, this.z[i]));
        this.h[i] = h; this.hu[i] = h * u(x, y); this.hv[i] = h * v(x, y);
      }
    }
  }

  /** list: [{x, y, rate, radius?}] rate は m³/秒、radius はマス数 */
  setSources(list) {
    this.rain.fill(0);
    for (const { x, y, rate, radius = 1.5 } of list) {
      const cells = [];
      let total = 0;
      for (let b = Math.floor(y - radius); b <= y + radius; b++) {
        for (let a = Math.floor(x - radius); a <= x + radius; a++) {
          const w = 1 - Math.hypot(a - x, b - y) / (radius + 1e-9);
          if (w <= 0 || a < 0 || b < 0 || a >= this.nx || b >= this.ny) continue;
          cells.push([this.at(a, b), w]);
          total += w;
        }
      }
      for (const [i, w] of cells) this.rain[i] += (rate * w) / total / this.dx ** 2;
    }
  }

  /** 縁の外側のマスに、縁の条件に合う水を入れる */
  applyEdges() {
    const { nx, ny } = this;
    const run = (edge, count, depthwise, inner, outer, normal, tangent, inward) => {
      for (let k = 0; k < count; k++) {
        for (let p = 1; p <= PAD; p++) {
          const o = outer(k, p), i = edge.type === 'wall' ? inner(k, p - 1) : inner(k, 0);
          let h = this.h[i], qn = normal[i];
          if (edge.type === 'wall') qn = -qn;
          else if (edge.type === 'open') { if (qn * inward > 0) qn = 0; }
          else {
            if (edge.depth !== undefined) h = edge.depth;
            if (edge.flow !== undefined) qn = edge.flow * inward;
          }
          this.h[o] = h; normal[o] = qn; tangent[o] = this.h[i] > DRY ? (tangent[i] * h) / this.h[i] : 0;
          // 外側の地面は、縁の傾きを延長する（川底が変わっても追従する）
          if (edge.type === 'wall') this.z[o] = this.z[i];
          else this.z[o] = this.z[i] + p * (this.z[i] - this.z[depthwise > 1 ? inner(k, 1) : i]);
          // 外側の地面が高いと縁に水がたまるので、流れ出る縁では縁の高さより上げない
          if (edge.type === 'open') this.z[o] = Math.min(this.z[o], this.z[i]);
        }
      }
    };
    const { west, east, north, south } = this.edges;
    run(west, ny, nx, (k, p) => this.at(p, k), (k, p) => this.at(-p, k), this.hu, this.hv, 1);
    run(east, ny, nx, (k, p) => this.at(nx - 1 - p, k), (k, p) => this.at(nx - 1 + p, k), this.hu, this.hv, -1);
    run(north, nx, ny, (k, p) => this.at(k, p), (k, p) => this.at(k, -p), this.hv, this.hu, 1);
    run(south, nx, ny, (k, p) => this.at(k, ny - 1 - p), (k, p) => this.at(k, ny - 1 + p), this.hv, this.hu, -1);
  }

  /** 水のある範囲を調べ、波が1マスを越えない範囲でいちばん長い時間刻み（秒）を返す */
  stableStep() {
    const { nx, ny, h, hu, hv, rain, row, col } = this;
    // 乾いた地面に水が出始めるときのために、波の速さの下限を置く（水深がマスの2%のときの速さ）
    let fastest = Math.sqrt(GRAVITY * 0.02 * this.dx);
    row.lo.fill(nx); row.hi.fill(-1); col.lo.fill(ny); col.hi.fill(-1);
    for (let y = 0; y < ny; y++) {
      for (let x = 0, i = this.at(0, y); x < nx; x++, i++) {
        const d = h[i];
        if (d <= DRY && rain[i] === 0) continue;
        if (x < row.lo[y]) row.lo[y] = x;
        if (x > row.hi[y]) row.hi[y] = x;
        if (y < col.lo[x]) col.lo[x] = y;
        if (y > col.hi[x]) col.hi[x] = y;
        if (d <= DRY) continue;
        const s = Math.max(Math.abs(hu[i]), Math.abs(hv[i])) / d + Math.sqrt(GRAVITY * d);
        if (s > fastest) fastest = s;
      }
    }
    // 1回の計算（2段）で水は2マスまで広がる
    const feeding = Object.values(this.edges).some((e) => e.type === 'fixed');
    for (const [range, cells] of [[row, nx], [col, ny]]) {
      const lo = range.lo.slice(), hi = range.hi.slice(), last = lo.length - 1;
      for (let l = 0; l <= last; l++) {
        let a = cells, b = -1;
        for (let m = Math.max(0, l - 2); m <= Math.min(last, l + 2); m++) { a = Math.min(a, lo[m]); b = Math.max(b, hi[m]); }
        range.lo[l] = feeding ? 0 : Math.max(0, a - 2);
        range.hi[l] = feeding ? cells - 1 : b < 0 ? -1 : Math.min(cells - 1, b + 2);
      }
    }
    return (this.cfl * this.dx) / fastest;
  }

  /** 1方向ぶんの流束を足し合わせる。q は進む向きの流量、r はそれに直交する流量 */
  sweep(range, cells, step, start, q, r, dq, dr, flux, share) {
    const { h, z, dh, hL, hR, eL, eR, uL, uR, vL, vR } = this;
    const scale = 1 / this.dx;
    let out = 0;
    for (let l = 0; l < range.lo.length; l++) {
      const base = start(l), lo = range.lo[l] + PAD, hi = range.hi[l] + PAD;
      if (hi < lo) continue;
      // 各マスの中の傾きから、左右の境目での値を求める
      for (let k = lo - 1; k <= hi + 1; k++) {
        const i = base + (k - PAD) * step, c = h[i], e = c + z[i];
        if (c <= DRY) {
          hL[k] = hR[k] = c; eL[k] = eR[k] = e; uL[k] = uR[k] = vL[k] = vR[k] = 0;
          continue;
        }
        const a = i - step, b = i + step, ha = h[a], hb = h[b];
        const u = q[i] / c, v = r[i] / c;
        const sh = 0.5 * minmod(c - ha, hb - c);
        const se = 0.5 * minmod(e - ha - z[a], hb + z[b] - e);
        const wet = ha > DRY && hb > DRY;
        const su = wet ? 0.5 * minmod(u - q[a] / ha, q[b] / hb - u) : 0;
        const sv = wet ? 0.5 * minmod(v - r[a] / ha, r[b] / hb - v) : 0;
        hL[k] = c - sh; hR[k] = c + sh;
        eL[k] = e - se; eR[k] = e + se;
        // 流量の平均が変わらないように、水深の偏りを打ち消す
        uL[k] = u - (su * hR[k]) / c; uR[k] = u + (su * hL[k]) / c;
        vL[k] = v - (sv * hR[k]) / c; vR[k] = v + (sv * hL[k]) / c;
      }
      for (let f = lo - 1; f <= hi; f++) {
        // 境目 f は、マス f の右側とマス f+1 の左側が接する所
        const i = base + (f - PAD) * step, j = i + step;
        const ha = hR[f], hb = hL[f + 1];
        if (ha <= DRY && hb <= DRY) continue;
        const za = eR[f] - ha, zb = eL[f + 1] - hb, top = Math.max(za, zb);
        // 段差の上に出ている水だけが、隣のマスとやりとりできる
        const p = Math.max(0, eR[f] - top), s = Math.max(0, eL[f + 1] - top);
        const ua = uR[f], ub = uL[f + 1];
        let fh = 0, fq = 0, fr = 0;
        if (p > 0 || s > 0) {
          const ca = Math.sqrt(GRAVITY * p), cb = Math.sqrt(GRAVITY * s);
          const slow = Math.min(p > 0 ? ua - ca : ub - 2 * cb, s > 0 ? ub - cb : ua - ca);
          const fast = Math.max(s > 0 ? ub + cb : ua + 2 * ca, p > 0 ? ua + ca : ub + cb);
          const qa = p * ua, qb = s * ub;
          const ma = qa * ua + 0.5 * GRAVITY * p * p, mb = qb * ub + 0.5 * GRAVITY * s * s;
          if (slow >= 0) { fh = qa; fq = ma; } else if (fast <= 0) { fh = qb; fq = mb; } else {
            const w = 1 / (fast - slow);
            fh = (fast * qa - slow * qb + slow * fast * (s - p)) * w;
            fq = (fast * ma - slow * mb + slow * fast * (qb - qa)) * w;
          }
          fr = fh * (fh > 0 ? vR[f] : vL[f + 1]);
        }
        flux[i] += fh * share;
        if (f >= PAD) {
          dh[i] -= fh * scale; dr[i] -= fr * scale;
          dq[i] -= (fq + 0.5 * GRAVITY * (ha * ha - p * p)) * scale;
        } else out -= fh;
        if (f < cells + PAD - 1) {
          dh[j] += fh * scale; dr[j] += fr * scale;
          dq[j] += (fq + 0.5 * GRAVITY * (hb * hb - s * s)) * scale;
        } else out += fh;
      }
      // マスの中の川底の傾きが水を押す力
      for (let k = lo; k <= hi; k++) {
        const i = base + (k - PAD) * step;
        if (h[i] > DRY) dq[i] += 0.5 * GRAVITY * (hL[k] + hR[k]) * (eL[k] - hL[k] - eR[k] + hR[k]) * scale;
      }
    }
    return out * this.dx;
  }

  /** 時間を dt 進めたときの値を求める（1次）。流れ出た水の割合（m³/秒）を返す */
  advance(dt) {
    const { nx, ny, h, hu, hv, dh, dhu, dhv, rain, stride, row } = this;
    this.applyEdges();
    dh.fill(0); dhu.fill(0); dhv.fill(0);
    const out = this.sweep(this.row, nx, 1, (l) => this.at(0, l), hu, hv, dhu, dhv, this.fx, 0.5 * dt)
      + this.sweep(this.col, ny, stride, (l) => this.at(l, 0), hv, hu, dhv, dhu, this.fy, 0.5 * dt);
    const rough = dt * GRAVITY * this.manning ** 2, thick = 3 * dt * this.viscosity;
    for (let y = 0; y < ny; y++) {
      for (let i = this.at(row.lo[y], y), end = this.at(row.hi[y], y); i <= end; i++) {
        const d = h[i] + dt * (dh[i] + rain[i]);
        if (d <= DRY) { h[i] = Math.max(0, d); hu[i] = hv[i] = 0; continue; }
        let a = hu[i] + dt * dhu[i], b = hv[i] + dt * dhv[i];
        if (rough > 0 || thick > 0) {
          // 摩擦を引いた後の流量 Q は、m Q + k Q² = 引く前の流量 を満たす。m が粘性、k が乱れによる摩擦
          const k = rough / (d * d * Math.cbrt(d)), m = 1 + thick / (d * d);
          const f = 2 / (m + Math.sqrt(m * m + 4 * k * Math.sqrt(a * a + b * b)));
          a *= f; b *= f;
        }
        h[i] = d; hu[i] = a; hv[i] = b;
      }
    }
    return out;
  }

  /** 1回進める。@returns 進んだ時間（秒） */
  step(limit = Infinity) {
    const { h, hu, hv, h0, hu0, hv0 } = this;
    const dt = Math.min(limit, this.stableStep());
    h0.set(h); hu0.set(hu); hv0.set(hv);
    const first = this.advance(dt), second = this.advance(dt);
    let rain = 0;
    for (let y = 0; y < this.ny; y++) {
      for (let i = this.at(this.row.lo[y], y), end = this.at(this.row.hi[y], y); i <= end; i++) {
        h[i] = 0.5 * (h[i] + h0[i]); hu[i] = 0.5 * (hu[i] + hu0[i]); hv[i] = 0.5 * (hv[i] + hv0[i]);
        rain += this.rain[i];
      }
    }
    this.volumeIn += rain * dt * this.dx ** 2;
    this.volumeOut += 0.5 * (first + second) * dt;
    this.time += dt;
    this.steps++;
    return dt;
  }

  runUntil(time) {
    while (this.time < time - 1e-9) this.step(time - this.time);
  }

  volume() {
    let sum = 0;
    for (let y = 0; y < this.ny; y++) for (let x = 0, i = this.at(0, y); x < this.nx; x++, i++) sum += this.h[i];
    return sum * this.dx ** 2;
  }

  /** (x, y) の水深、流速、フルード数（1を超えると、流れが波より速い急流） */
  sample(x, y) {
    const i = this.at(x, y), depth = this.h[i];
    const speed = depth > DRY ? Math.hypot(this.hu[i], this.hv[i]) / depth : 0;
    return { depth, speed, froude: depth > DRY ? speed / Math.sqrt(GRAVITY * depth) : 0 };
  }
}
