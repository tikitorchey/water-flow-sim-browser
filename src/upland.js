// 雨と山の計算。1回の計算で数百〜数千年を進め、雨水が山を刻む様子を解く。描画にもブラウザにも依存しない。
// 単位は m と年。高さは「岩盤の高さ + 土の厚さ」。
//
// 書いてある法則
//   1. 雨水は低い方へ流れ、集まる。くぼ地は水で満ちてから、いちばん低い縁を越えて流れ出る。
//   2. 集まった水は、底を引きずる力に応じて地面を削る。
//   3. 岩は風化して土になる。土が厚いほど、下の岩は風化しにくい。
//   4. 土は低い方へ少しずつずり落ちる。勾配が限界に近づくと急に速くなり、限界を超えた斜面は崩れる。
//   5. 地面は一定の速さで隆起する。
// 「谷」「尾根」「支流」という処理はない。
//
// 使っている式
//   水の向き      : D∞ 法（Tarboton, 1997）。8方向に限らず、2マスに分けて流す
//   削る速さ      : K A^m S^n（A は集水面積、S は勾配）。hydraulics() が、雨量とマニング則から K・m・n を導く
//   土のずり落ち  : D S / (1 − (S/Sc)²)（Roering et al., 1999）
//   風化          : P0 exp(−土の厚さ / 0.5 m ほど)（Heimsath et al., 1997）

/** 2つの隣のマスで作る三角形。[縦横の隣 dx, dy, 斜めの隣 dx, dy] */
const FACETS = [[1, 0, 1, 1], [0, 1, 1, 1], [0, 1, -1, 1], [-1, 0, -1, 1], [-1, 0, -1, -1], [0, -1, -1, -1], [0, -1, 1, -1], [1, 0, 1, -1]];
const YEAR = 3.156e7; // 秒

/**
 * 雨量と川の水理から、削る速さの式 K A^m S^n の係数を導く。
 * 水深はマニング則、削る速さは「底を引きずる力 τ の power 乗」に比例するとして解く。
 * @param {object} o
 * @param {number} o.runoff 地面を流れる雨の量（m/年）
 * @param {number} o.wet 雨が流れている時間の割合。年間の雨がこの時間に集中する
 * @param {number} o.width 川幅 = width × 流量^spread（m、m³/s）。spread は岩を削る川の実測の平均 0.35（Lague, 2014）。平野の砂利の川では 0.5 ほど
 * @param {number} o.erodibility τ = 1 Pa のとき、流れている間に削る速さ（m/年）
 */
export function hydraulics({ runoff = 1, wet = 0.02, width = 4, spread = 0.35, manning = 0.04, power = 1.5, erodibility = 1.5e-5 }) {
  // 単位幅の流量 q = Q / (width Q^spread)、水深 h = (q n / √S)^0.6、τ = ρ g h S
  const flow = runoff / YEAR / wet; // 1 m² が川へ出す水（m³/s）
  const m = 0.6 * (1 - spread) * power, n = 0.7 * power;
  const K = wet * erodibility * (9810 * (manning / width) ** 0.6 * flow ** (0.6 * (1 - spread))) ** power;
  return { K, m, n };
}

export class Upland {
  /**
   * @param {object} o
   * @param {number} o.nx @param {number} o.ny @param {number} o.dx マスの大きさ（m）
   * @param {ArrayLike<number>} o.height 最初の高さ（m）
   * @param {number} o.K @param {number} o.m @param {number} o.n 川が削る速さの係数
   * @param {number} [o.threshold] これより K A^m S^n が小さいと削れない（m/年）
   * @param {ArrayLike<number>} [o.hardness] 岩の削れにくさの倍率。省くと一様
   * @param {number} [o.softSoil] 斜面の土は岩の何倍削れやすいか
   * @param {number} [o.alluvium] 川に落ちた土は岩の何倍削れやすいか
   * @param {number} o.creep 土のずり落ちやすさ D（m²/年）
   * @param {number} [o.steepest] 斜面の限界の勾配 Sc。Infinity なら単純な拡散
   * @param {{rate:number, depth:number}|null} [o.weathering] 風化の速さ（m/年）と、効きが 1/e になる土の厚さ（m）。null なら土は尽きない
   * @param {number} o.uplift 隆起の速さ（m/年）
   * @param {{west?:string, east?:string, north?:string, south?:string}} [o.edges] 'outlet' 高さを固定した流れ出し口 / 'wall' / 'wrap' 反対側とつながる
   */
  constructor({ nx, ny, dx, height, K, m, n = 1, threshold = 0, hardness, softSoil = 1, alluvium = 30, creep, steepest = Infinity, weathering = null, uplift, edges = {} }) {
    Object.assign(this, { nx, ny, dx, K, m, n, threshold, softSoil, alluvium, creep, steepest, weathering, uplift });
    this.edges = { west: 'outlet', east: 'outlet', north: 'outlet', south: 'outlet', ...edges };
    const size = nx * ny;
    this.z = Float64Array.from(height);
    this.soil = new Float64Array(size);
    this.hardness = hardness ? Float64Array.from(hardness) : new Float64Array(size).fill(1);
    this.filled = new Float64Array(size); // くぼ地を水で満たした水面の高さ
    this.area = new Float64Array(size); // 集水面積（m²）
    this.slope = new Float64Array(size);
    this.first = new Int32Array(size); this.second = new Int32Array(size); // 水の行き先
    this.share = new Float64Array(size); // second へ行く割合
    this.along = new Float64Array(size); this.across = new Float64Array(size);
    this.order = new Int32Array(size); // 低い順
    this.delta = new Float64Array(size);
    this.fixed = new Uint8Array(size);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const e = this.edges;
        if ((x === 0 && e.west === 'outlet') || (x === nx - 1 && e.east === 'outlet') || (y === 0 && e.north === 'outlet') || (y === ny - 1 && e.south === 'outlet')) this.fixed[y * nx + x] = 1;
      }
    }
    this.neighbour = new Int32Array(size * 8).fill(-1);
    [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]].forEach(([a, b], d) => {
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) this.neighbour[(y * nx + x) * 8 + d] = this.index(x + a, y + b);
    });
    this.time = 0;
    this.lifted = this.gone = 0; // 隆起した体積と、川と縁から出た体積（m³）
    this.route();
  }

  /** (x, y) のマスの番号。域外なら −1 */
  index(x, y) {
    const { nx, ny, edges } = this;
    if (x < 0 || x >= nx) { if (edges.west !== 'wrap') return -1; x = (x + nx) % nx; }
    if (y < 0 || y >= ny) { if (edges.north !== 'wrap') return -1; y = (y + ny) % ny; }
    return y * nx + x;
  }

  /** くぼ地を満たし（Barnes et al., 2014 の優先度つき流し込み）、低い順の並びも同時に得る */
  flood() {
    const { z, filled, order, neighbour, fixed } = this, size = z.length;
    const heap = new Int32Array(size + 1), seen = new Uint8Array(size);
    let count = 0, done = 0;
    const push = (i) => {
      let k = ++count;
      const v = filled[i];
      while (k > 1 && filled[heap[k >> 1]] > v) { heap[k] = heap[k >> 1]; k >>= 1; }
      heap[k] = i;
    };
    const pop = () => {
      const top = heap[1], last = heap[count--], v = filled[last];
      let k = 1;
      for (;;) {
        let c = 2 * k;
        if (c > count) break;
        if (c < count && filled[heap[c + 1]] < filled[heap[c]]) c++;
        if (filled[heap[c]] >= v) break;
        heap[k] = heap[c]; k = c;
      }
      heap[k] = last;
      return top;
    };
    for (let i = 0; i < size; i++) if (fixed[i]) { filled[i] = z[i]; seen[i] = 1; push(i); }
    while (count > 0) {
      const i = pop();
      order[done++] = i;
      for (let d = 0; d < 8; d++) {
        const j = neighbour[i * 8 + d];
        if (j < 0 || seen[j]) continue;
        seen[j] = 1;
        filled[j] = Math.max(z[j], filled[i] + 1e-7); // わずかに傾けて、平らな水面でも出口へ向かわせる
        push(j);
      }
    }
  }

  /** これより広い範囲の水が集まるマスを、川とみなす（m²） */
  channel() { return 20 * this.dx ** 2; }

  /** 水の向きと集水面積を求める */
  route() {
    this.flood();
    const { nx, dx, filled: f, area, slope, first, second, share, along, across, order, fixed, z } = this, channel = this.channel();
    area.fill(dx * dx);
    for (let o = order.length - 1; o >= 0; o--) {
      const i = order[o], x = i % nx, y = (i / nx) | 0;
      first[i] = second[i] = -1; slope[i] = 0;
      if (fixed[i]) continue;
      let best = 0, turn = 0;
      for (const [ax, ay, bx, by] of FACETS) {
        const a = this.index(x + ax, y + ay), b = this.index(x + bx, y + by);
        if (a < 0) { // 壁ぎわでは斜めの隣もない
          continue;
        }
        const s1 = (f[i] - f[a]) / dx;
        if (b < 0) { if (s1 > best) { best = s1; first[i] = a; second[i] = a; turn = 0; } continue; }
        const s2 = (f[a] - f[b]) / dx;
        let r = Math.atan2(s2, s1), s = Math.hypot(s1, s2);
        if (r < 0) { r = 0; s = s1; } else if (r > Math.PI / 4) { r = Math.PI / 4; s = (f[i] - f[b]) / (dx * Math.SQRT2); }
        if (s > best) { best = s; first[i] = a; second[i] = b; turn = r; }
      }
      if (first[i] < 0) continue;
      const w = turn / (Math.PI / 4);
      // 分けた先が自分より高いと水が巡ってしまうので、低い方だけに流す
      share[i] = f[second[i]] >= f[i] ? 0 : f[first[i]] >= f[i] ? 1 : w;
      // 水が集まって川になると、川幅はマスより細い。川は2マスに分かれず、近い方へ流れる
      if (area[i] > channel) share[i] = share[i] > 0.5 ? 1 : 0;
      along[i] = Math.cos(turn) / dx; across[i] = Math.sin(turn) / dx;
      slope[i] = z[i] < f[i] - 1e-3 ? 0 : best; // 湖の底は削れない
      area[first[i]] += area[i] * (1 - share[i]);
      area[second[i]] += area[i] * share[i];
    }
  }

  /** 川が削る。下流から順に解くので、時間刻みを長くしても発散しない */
  incise(dt) {
    const { z, soil, K, m, n, threshold, area, slope, first, second, along, across, order, hardness, softSoil, alluvium, dx, weathering } = this, channel = this.channel();
    for (const i of order) {
      if (slope[i] <= 0) continue;
      const a = first[i], b = second[i];
      const wear = K * area[i] ** m * slope[i] ** (n - 1);
      const cut = (k, time, from) => { // 係数 k で time 年削ったときの深さ
        const c = time * k, low = c * (across[i] * (z[a] - z[b]) - along[i] * z[a]) - time * threshold;
        return Math.max(0, (c * along[i] * from + low) / (1 + c * along[i]));
      };
      let deep;
      if (weathering) { // まず土、なくなったら岩。川に落ちた土は根を失っているので、斜面の土より削れやすい
        deep = cut(wear * (area[i] > channel ? alluvium : softSoil), dt, z[i]);
        if (deep > soil[i]) deep = soil[i] + cut(wear / hardness[i], dt * (1 - soil[i] / deep), z[i] - soil[i]);
      } else deep = cut(wear / hardness[i], dt, z[i]);
      // 流れ込む先より低くは掘れない
      deep = Math.min(deep, Math.max(0, z[i] - Math.min(z[a], z[b])));
      z[i] -= deep;
      if (weathering) soil[i] = Math.max(0, soil[i] - deep);
      this.gone += deep * dx * dx;
    }
  }

  /** 岩を土に変える。高さは変わらない（かさの増え方は無視する） */
  weather(dt) {
    if (!this.weathering) return;
    const { rate, depth } = this.weathering, { soil, fixed } = this;
    // dh/dt = rate exp(−h/depth) の厳密解
    for (let i = 0; i < soil.length; i++) if (!fixed[i]) soil[i] = depth * Math.log(Math.exp(soil[i] / depth) + (rate * dt) / depth);
  }

  /** 土のずり落ちと、限界を超えた斜面の崩れ */
  slide(dt) {
    const { nx, ny, dx, z, soil, creep, steepest, neighbour, delta, fixed, weathering } = this;
    const most = 12; // 限界の近くで速くなる倍率の上限。これより先は崩れとして扱う
    const rounds = Math.max(1, Math.ceil((dt * creep * (steepest < Infinity ? most : 1)) / (0.2 * dx * dx)));
    const t = dt / rounds;
    // 壁ぎわでは、壁の側の斜めの分を縦横に足す
    const { west, east, north, south } = this.edges;
    const missing = (i, d) => {
      const x = i % nx, y = (i / nx) | 0;
      return d === 0 ? (y === 0 && north !== 'wrap') + (y === ny - 1 && south !== 'wrap') : (x === 0 && west !== 'wrap') + (x === nx - 1 && east !== 'wrap');
    };
    for (let r = 0; r < rounds; r++) {
      delta.fill(0);
      for (let i = 0; i < nx * ny; i++) {
        for (let d = 0; d < 8; d++) {
          if (d === 2 || d === 3 || d === 6 || d === 7) continue; // 向かい合う組は1度だけ
          const j = neighbour[i * 8 + d];
          if (j < 0) continue;
          // 縦横に 2/3、斜めに 1/3 の重み。向きによる差が小さい
          const diagonal = d >= 4, far = diagonal ? dx * Math.SQRT2 : dx;
          const s = (z[i] - z[j]) / far, part = Math.abs(s) / steepest;
          const speed = part * part < 1 - 1 / most ? 1 / (1 - part * part) : most;
          let v = (creep * speed * (z[i] - z[j]) * t) / (dx * dx) * (diagonal ? 1 / 6 : 2 / 3 + missing(i, d) / 6);
          if (weathering) { // 動けるのは土だけ。薄いと動く量も減る
            const h = soil[v > 0 ? i : j];
            v = Math.sign(v) * Math.min(Math.abs(v) * (1 - Math.exp(-h / weathering.depth)), h / 8);
          }
          delta[i] -= v; delta[j] += v;
        }
      }
      for (let i = 0; i < z.length; i++) {
        if (fixed[i]) { this.gone += delta[i] * dx * dx; continue; }
        z[i] += delta[i];
        if (weathering) soil[i] = Math.max(0, soil[i] + delta[i]);
      }
    }
    if (steepest < Infinity) this.collapse();
  }

  /** 限界の勾配より高い分は、岩ごと崩れて低い隣へ落ちる */
  collapse() {
    const { z, soil, dx, steepest, neighbour, order, fixed, weathering } = this;
    for (let round = 0; round < 3; round++) {
      let moved = false;
      for (const i of order) {
        if (fixed[i]) continue;
        let over = 0, to = -1;
        for (let d = 0; d < 8; d++) {
          const j = neighbour[i * 8 + d];
          if (j < 0) continue;
          const e = z[i] - z[j] - steepest * dx * (d < 4 ? 1 : Math.SQRT2);
          if (e > over) { over = e; to = j; }
        }
        if (over < 1e-3) continue;
        const v = over / 2;
        moved = true;
        z[i] -= v;
        if (weathering) soil[i] = Math.max(0, soil[i] - v);
        if (fixed[to]) this.gone += v * dx * dx;
        else { z[to] += v; if (weathering) soil[to] += v; }
      }
      if (!moved) return;
    }
  }

  step(dt) {
    const { z, fixed, uplift, dx } = this;
    for (let i = 0; i < z.length; i++) if (!fixed[i]) { z[i] += uplift * dt; this.lifted += uplift * dt * dx * dx; }
    this.route();
    this.incise(dt);
    this.weather(dt);
    this.slide(dt);
    this.time += dt;
  }

  run(years, dt) { for (const end = this.time + years; this.time < end - dt / 2;) this.step(dt); }

  volume() { return this.z.reduce((a, b) => a + b, 0) * this.dx ** 2; }
}

/**
 * 川の勾配と集水面積の関係 S ∝ A^(−θ) から、θ（川の凹み具合）を求める。
 * 集水面積の対数で区切った平均に直線を当てはめる。from 以上の面積を川とみなす
 */
export function concavity({ area, slope, fixed }, from, to = Infinity) {
  const bins = new Map();
  for (let i = 0; i < area.length; i++) {
    if (fixed[i] || area[i] < from || area[i] > to || slope[i] <= 0) continue;
    const k = Math.floor(Math.log10(area[i]) * 5), b = bins.get(k) ?? [0, 0, 0];
    b[0]++; b[1] += Math.log10(area[i]); b[2] += Math.log10(slope[i]);
    bins.set(k, b);
  }
  const points = [...bins.values()].filter((b) => b[0] >= 5).map(([n, a, s]) => [a / n, s / n]).sort((a, b) => a[0] - b[0]);
  const { slope: k, at } = fit(points);
  return { theta: -k, points, line: at };
}

/** 直線の当てはめ（最小二乗） */
export function fit(points) {
  const n = points.length, mx = points.reduce((a, p) => a + p[0], 0) / n, my = points.reduce((a, p) => a + p[1], 0) / n;
  let xy = 0, xx = 0;
  for (const [x, y] of points) { xy += (x - mx) * (y - my); xx += (x - mx) ** 2; }
  const slope = xy / xx;
  return { slope, at: (x) => my + slope * (x - mx) };
}

/**
 * ハックの法則 L ∝ A^h の指数。L は、そのマスへ流れ込むいちばん長い川筋の長さ
 */
export function hack(u, from) {
  const { area, first, second, share, order, nx, dx, fixed } = u, length = new Float64Array(area.length);
  for (let o = order.length - 1; o >= 0; o--) {
    const i = order[o];
    if (first[i] < 0) continue;
    const main = share[i] > 0.5 ? second[i] : first[i], straight = main % nx === i % nx || ((main / nx) | 0) === ((i / nx) | 0);
    length[main] = Math.max(length[main], length[i] + dx * (straight ? 1 : Math.SQRT2));
  }
  const points = [];
  for (let i = 0; i < area.length; i++) if (!fixed[i] && area[i] > from) points.push([Math.log10(area[i]), Math.log10(length[i])]);
  return fit(points).slope;
}
