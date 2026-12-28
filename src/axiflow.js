// 縦の断面（半径 r と高さ z）で解く水の計算。滝の落下、滝つぼの対流、穴の中の渦のための部品。
// 軸のまわりに同じ形が続くとみなし（軸対称）、回る流れ v も一緒に解く。単位は SI。
//
// 解いているもの: 質量の保存、3方向の運動量の保存（ナビエ・ストークス方程式）、粘性、壁の摩擦。
// 乱れは、かき混ぜの強さを表す1つの渦粘性 nu で代表させる。

const KAPPA = 0.4;

/** なめらかな所は2次精度、急な所は1次精度で運ぶ（van Leer の制限関数） */
function carry(speed, a, b, c, d) {
  // 並びは a b | c d で、b と c の間の面を通る量
  if (speed > 0) { const s = b - a, t = c - b; return speed * (s * t > 0 ? b + (s * t) / (s + t) : b); }
  const s = d - c, t = c - b;
  return speed * (s * t > 0 ? c - (s * t) / (s + t) : c);
}

export class AxiFlow {
  /**
   * nr, nz: マスの数。k は下から上へ数える
   * nu: 粘性（m²/s）。数か、水面からの深さを受けて粘性を返す関数。rough: 壁の粗さ z0（m）。0 なら、壁で速さが0になる層流の壁
   * inlet(r): 上の面から入る下向きの速さ。lid(r): 上の面が回る速さ。null なら、水面のように摩擦がない
   * openFrom: この段から上は、外周から水が出ていける
   */
  constructor({ nr, nz, dx, nu, rough = 0, inlet = null, lid = null, openFrom = nz }) {
    Object.assign(this, { nr, nz, dx, rough, openFrom });
    this.nc = new Float64Array(nz); this.nf = new Float64Array(nz + 1); // 段ごとの粘性（マスの中心と、下の面）
    this.setViscosity(nu);
    const n = nr * nz;
    this.solid = new Uint8Array(n);
    this.u = new Float64Array((nr + 1) * nz); // 外向き。r = i dx の面
    this.w = new Float64Array(nr * (nz + 1)); // 上向き。z = k dx の面
    this.v = new Float64Array(n); // 回る向き。マスの中心
    this.p = new Float64Array(n); // 圧力 ÷ 密度
    this.gu = new Float64Array(this.u.length); // 圧力が水を押す加速度
    this.gw = new Float64Array(this.w.length);
    this.u2 = new Float64Array(this.u.length); this.w2 = new Float64Array(this.w.length); this.v2 = new Float64Array(n); this.rv = new Float64Array(n);
    this.shear = new Float64Array(n); // 流れのずれの強さ（1/s）
    this.ustar = new Float64Array(n); // 壁に接するマスの摩擦速度
    this.b = new Float64Array(n); this.diag = new Float64Array(n);
    this.top = new Float64Array(nr); this.lid = null;
    this.time = 0; this.change = Infinity; this.dt = 0;
    this.setTop(inlet, lid);
    this.setSolid(() => false);
  }

  setViscosity(nu) {
    const { nz, dx } = this, at = typeof nu === 'function' ? nu : () => nu;
    for (let k = 0; k < nz; k++) this.nc[k] = at((nz - k - 0.5) * dx);
    for (let k = 0; k <= nz; k++) this.nf[k] = at((nz - k) * dx);
    this.nu = Math.max(...this.nc);
    this.change = Infinity;
  }

  setTop(inlet, lid) {
    const { nr, dx } = this;
    for (let i = 0; i < nr; i++) this.top[i] = inlet ? -inlet((i + 0.5) * dx) : 0;
    this.lid = lid ? Float64Array.from({ length: nr }, (_, i) => lid((i + 0.5) * dx)) : null;
    this.change = Infinity;
  }

  /** 岩や砂利で埋まったマスを決める */
  setSolid(f) {
    const { nr, nz, solid } = this;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nr; i++) solid[k * nr + i] = f(i, k) ? 1 : 0;
    this.refresh();
  }

  /** solid を書き換えたあとに呼ぶ */
  refresh() {
    const { nr, nz, solid, u, w, v, p, top, diag, openFrom } = this;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i;
        if (solid[c]) { v[c] = 0; p[c] = 0; u[k * (nr + 1) + i] = u[k * (nr + 1) + i + 1] = 0; w[c] = 0; w[c + nr] = 0; }
      }
    }
    for (let i = 0; i < nr; i++) { w[i] = 0; w[nz * nr + i] = solid[(nz - 1) * nr + i] ? 0 : top[i]; }
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i, r = i + 0.5;
        if (solid[c]) { diag[c] = 0; continue; }
        let d = 0;
        if (i > 0 && !solid[c - 1]) d += i / r;
        if (i < nr - 1 ? !solid[c + 1] : k >= openFrom) d += (i + 1) / r;
        if (k > 0 && !solid[c - nr]) d++;
        if (k < nz - 1 && !solid[c + nr]) d++;
        diag[c] = d;
      }
    }
    this.change = Infinity;
  }

  stableStep() {
    let m = 1e-9;
    for (const a of [this.u, this.w, this.v]) for (let i = 0; i < a.length; i++) { const s = Math.abs(a[i]); if (s > m) m = s; }
    if (this.lid) for (const s of this.lid) m = Math.max(m, Math.abs(s));
    for (const s of this.top) m = Math.max(m, Math.abs(s));
    return Math.min((0.35 * this.dx) / m, (0.2 * this.dx * this.dx) / this.nu);
  }

  /** 壁ぎわの速さ s に対する、壁の摩擦（速さの2乗の単位）。s と同じ符号 */
  drag(s, other = 0) {
    if (this.rough === 0) return (this.nu * s) / (this.dx / 2);
    const c = KAPPA / Math.log(Math.max(this.dx / 2 / this.rough, 2) );
    return c * c * s * Math.hypot(s, other);
  }

  step(dt = this.stableStep()) {
    const { nr, nz, dx, nc, nf, solid, u, w, v, u2, w2, v2, lid, top, openFrom } = this;
    const n1 = nr + 1, inv = 1 / dx, S = (i, k) => i < 0 ? 0 : i >= nr ? (k >= openFrom ? 0 : 1) : k < 0 ? 1 : k >= nz ? 0 : solid[k * nr + i];
    // 外向きの運動量
    for (let k = 0; k < nz; k++) {
      const nh = nc[k] * inv * inv, nt = nf[k + 1] * inv * inv, nb = nf[k] * inv * inv;
      for (let i = 1; i < nr; i++) {
        const f = k * n1 + i, c = k * nr + i;
        if (solid[c] || solid[c - 1]) { u2[f] = 0; continue; }
        const q = u[f], qe = u[f + 1], qw = u[f - 1];
        const ue = (q + qe) / 2, uw = (q + qw) / 2;
        const fe = carry(ue, qw, q, qe, i + 2 <= nr ? u[f + 2] : qe) * (i + 0.5);
        const fw = carry(uw, i >= 2 ? u[f - 2] : -qe, qw, q, qe) * (i - 0.5);
        const wt = (w[c + nr] + w[c + nr - 1]) / 2, wb = (w[c] + w[c - 1]) / 2;
        const up = k < nz - 1 ? u[f + n1] : (lid ? -q : q), dn = k > 0 ? u[f - n1] : 0;
        const ft = carry(wt, dn, q, up, k < nz - 2 ? u[f + 2 * n1] : up), fb = carry(wb, k > 1 ? u[f - 2 * n1] : dn, dn, q, up);
        let visc = nh * (((i + 0.5) * (qe - q) - (i - 0.5) * (q - qw)) / i - q / (i * i));
        const swirl = (v[c] + v[c - 1]) / 2;
        const wallT = k < nz - 1 && solid[c + nr] && solid[c + nr - 1], wallB = k === 0 || (solid[c - nr] && solid[c - nr - 1]);
        visc += wallT ? -this.drag(q, swirl) * inv : nt * (up - q);
        visc += wallB ? -this.drag(q, swirl) * inv : nb * (dn - q);
        u2[f] = q + dt * (visc - ((fe - fw) / i + ft - fb) * inv + (v[c] * v[c] + v[c - 1] * v[c - 1]) / 2 / (i * dx));
      }
      // 外周。開いている段は、内側の流れをそのまま出す
      const f = k * n1 + nr;
      u2[f] = k >= openFrom && !solid[k * nr + nr - 1] ? u2[f - 1] * (nr - 1) / nr : 0;
      u2[k * n1] = 0;
    }
    // 上向きの運動量
    for (let k = 1; k < nz; k++) {
      const nh = nf[k] * inv * inv, nt = nc[k] * inv * inv, nb = nc[k - 1] * inv * inv;
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i;
        if (solid[c] || solid[c - nr]) { w2[c] = 0; continue; }
        const q = w[c], r = i + 0.5, up = w[c + nr], dn = w[c - nr];
        const ft = carry((q + up) / 2, dn, q, up, k < nz - 1 ? w[c + 2 * nr] : up), fb = carry((q + dn) / 2, k > 1 ? w[c - 2 * nr] : 0, dn, q, up);
        const e = k * n1 + i + 1, ue = (u[e] + u[e - n1]) / 2, uw = (u[e - 1] + u[e - 1 - n1]) / 2;
        const qe = i < nr - 1 ? w[c + 1] : q, qw = i > 0 ? w[c - 1] : q;
        const fe = carry(ue, qw, q, qe, i < nr - 2 ? w[c + 2] : qe) * (i + 1), fw = i > 0 ? carry(uw, i > 1 ? w[c - 2] : qw, qw, q, qe) * i : 0;
        const swirl = (v[c] + v[c - nr]) / 2;
        const wallE = S(i + 1, k) && S(i + 1, k - 1), wallW = i > 0 && solid[c - 1] && solid[c - 1 - nr];
        let visc = nt * (up - q) + nb * (dn - q);
        visc += ((wallE ? -this.drag(q, swirl) * inv : nh * (qe - q)) * (i + 1) + (wallW ? -this.drag(q, swirl) * inv : nh * (qw - q)) * i) / r;
        w2[c] = q + dt * (visc - ((fe - fw) / r + ft - fb) * inv);
      }
    }
    for (let i = 0; i < nr; i++) { w2[i] = 0; w2[nz * nr + i] = solid[(nz - 1) * nr + i] ? 0 : top[i]; }
    // 回る運動量。r v（角運動量）を運び、ねじりの力を伝える
    let spinning = !!lid;
    if (!spinning) for (let c = 0; c < v.length; c++) if (v[c] !== 0) { spinning = true; break; }
    if (spinning) {
      const { rv } = this;
      for (let k = 0; k < nz; k++) for (let i = 0; i < nr; i++) rv[k * nr + i] = (i + 0.5) * v[k * nr + i];
      for (let k = 0; k < nz; k++) {
        const nh = nc[k] * inv * inv, nt = nf[k + 1] * inv * inv, nb = nf[k] * inv * inv;
        for (let i = 0; i < nr; i++) {
          const c = k * nr + i;
          if (solid[c]) { v2[c] = 0; continue; }
          const r = i + 0.5, q = v[c], e = k * n1 + i + 1;
          const l = rv[c], lw = i > 0 ? rv[c - 1] : l, le = i < nr - 1 ? rv[c + 1] : l;
          const fe = carry(u[e], lw, l, le, i < nr - 2 ? rv[c + 2] : le) * (i + 1), fw = i > 0 ? carry(u[e - 1], i > 1 ? rv[c - 2] : lw, lw, l, le) * i : 0;
          const up = k < nz - 1 ? v[c + nr] : (lid ? 2 * lid[i] - q : q), dn = k > 0 ? v[c - nr] : 0;
          const ft = carry(w[c + nr], dn, q, up, k < nz - 2 ? v[c + 2 * nr] : up), fb = k > 0 ? carry(w[c], k > 1 ? v[c - 2 * nr] : 0, dn, q, up) : 0;
          const wa = (w[c] + w[c + nr]) / 2, ua = (u[e] + u[e - 1]) / 2;
          let visc = 0;
          visc += (S(i + 1, k) ? -this.drag(q, wa) * inv : i === nr - 1 ? 0 : nh * (i + 1) * (v[c + 1] / (r + 1) - q / r)) * (i + 1) ** 2 / (r * r);
          if (i > 0) visc += (solid[c - 1] ? -this.drag(q, wa) * inv : nh * i * (v[c - 1] / (r - 1) - q / r)) * (i * i) / (r * r);
          visc += k < nz - 1 && solid[c + nr] ? -this.drag(q, ua) * inv : nt * (up - q);
          visc += k === 0 || solid[c - nr] ? -this.drag(q, ua) * inv : nb * (dn - q);
          v2[c] = q + dt * (visc - ((fe - fw) / (r * r) + ft - fb) * inv);
        }
      }
    } else v2.fill(0);
    const sweeps = this.project(dt);
    let most = 0, scale = 1e-9;
    for (const [a, b] of [[u, u2], [w, w2], [v, v2]]) {
      for (let j = 0; j < a.length; j++) { const d = Math.abs(b[j] - a[j]); if (d > most) most = d; const s = Math.abs(b[j]); if (s > scale) scale = s; }
    }
    [this.u, this.u2] = [u2, u]; [this.w, this.w2] = [w2, w]; [this.v, this.v2] = [v2, v];
    /** 1マス流れる時間あたりの、速さの変わり方。小さければ流れは落ち着いている */
    this.change = (most / scale) * (dx / (scale * dt));
    this.time += dt; this.dt = dt;
    return sweeps;
  }

  /** 水が湧いたり消えたりしないように、圧力を決めて流速を直す */
  project(dt) {
    const { nr, nz, dx, solid, p, u2, w2, gu, gw, b, diag, openFrom } = this, n1 = nr + 1;
    let scale = 1e-12;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i, r = i + 0.5, f = k * n1 + i;
        if (solid[c]) continue;
        b[c] = (((i + 1) * u2[f + 1] - i * u2[f]) / r + w2[c + nr] - w2[c]) * (dx / dt);
        scale = Math.max(scale, Math.abs(u2[f]), Math.abs(w2[c]));
      }
    }
    for (const s of this.top) scale = Math.max(scale, Math.abs(s));
    const good = 3e-4 * scale * (dx / dt), omega = 2 / (1 + Math.PI / Math.max(12, Math.min(nr, nz) * 1.3));
    let sweeps = 0, worst;
    do {
      worst = 0;
      for (let color = 0; color < 2; color++) {
        for (let k = 0; k < nz; k++) {
          for (let i = (k + color) & 1; i < nr; i += 2) {
            const c = k * nr + i, d = diag[c];
            if (d === 0) continue;
            const r = i + 0.5;
            let s = -b[c];
            if (i > 0 && !solid[c - 1]) s += (i / r) * p[c - 1];
            if (i < nr - 1 && !solid[c + 1]) s += ((i + 1) / r) * p[c + 1];
            if (k > 0 && !solid[c - nr]) s += p[c - nr];
            if (k < nz - 1 && !solid[c + nr]) s += p[c + nr];
            const e = s - d * p[c];
            p[c] += (omega * e) / d;
            if (Math.abs(e) > worst) worst = Math.abs(e);
          }
        }
      }
      sweeps++;
    } while (worst > good && sweeps < 200);
    const h = 1 / dx;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i;
        const f = k * n1 + i;
        gu[f] = i > 0 && !solid[c] && !solid[c - 1] ? (p[c - 1] - p[c]) * h : 0;
        u2[f] += dt * gu[f];
        gw[c] = k > 0 && !solid[c] && !solid[c - nr] ? (p[c - nr] - p[c]) * h : 0;
        w2[c] += dt * gw[c];
      }
      const c = k * nr + nr - 1, f = k * n1 + nr;
      gu[f] = k >= openFrom && !solid[c] ? p[c] * h : 0;
      u2[f] += dt * gu[f];
    }
    return sweeps;
  }

  /** 流れのずれの強さと、壁の摩擦速度を求める */
  analyse() {
    const { nr, nz, dx, solid, u, w, v, shear, ustar, openFrom } = this, n1 = nr + 1;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i;
        shear[c] = ustar[c] = 0;
        if (solid[c]) continue;
        const f = k * n1 + i, r = (i + 0.5) * dx, ua = (u[f] + u[f + 1]) / 2, wa = (w[c] + w[c + nr]) / 2;
        const open = (d) => c + d >= 0 && c + d < solid.length && !solid[c + d];
        const L = i > 0 && open(-1), R = i < nr - 1 && open(1), D = k > 0 && open(-nr), U = k < nz - 1 && open(nr);
        const mid = (g, m, lo, hi) => (lo && hi ? (g(1) - g(-1)) / (2 * dx) : hi ? (g(1) - m) / dx : lo ? (m - g(-1)) / dx : 0);
        const wr = mid((s) => (w[c + s] + w[c + s + nr]) / 2, wa, L, R), uz = mid((s) => (u[f + s * n1] + u[f + s * n1 + 1]) / 2, ua, D, U);
        const vr = mid((s) => v[c + s] / (r + s * dx), v[c] / r, L, R) * r, vz = mid((s) => v[c + s * nr], v[c], D, U);
        const ur = (u[f + 1] - u[f]) / dx, wz = (w[c + nr] - w[c]) / dx;
        shear[c] = Math.sqrt(2 * (ur * ur + wz * wz + (ua / r) ** 2) + (wr + uz) ** 2 + vr * vr + vz * vz);
        let t = 0;
        if (!D) t = Math.max(t, this.drag(Math.hypot(ua, v[c])));
        if (k < nz - 1 && !U) t = Math.max(t, this.drag(Math.hypot(ua, v[c])));
        if ((i > 0 && !L) || (i < nr - 1 ? !R : k < openFrom)) t = Math.max(t, this.drag(Math.hypot(wa, v[c])));
        // 噴流が突き当たる所では、せき止められた勢い（圧力）も底をこする力になる
        if (t > 0 && openFrom < nz && this.rough > 0 && this.p[c] > 0) t += this.drag(1) * 2 * this.p[c];
        // 平均の流れが弱くても、乱れの脈動は底をこする（Soulsby の関係: 力 = 0.19 × 乱れのエネルギー）
        if (t > 0 && this.rough > 0) t = Math.max(t, (0.19 * this.nc[k] * shear[c]) / 0.3);
        ustar[c] = Math.sqrt(t);
      }
    }
  }

  /** 流れが落ち着くまで進める */
  settle(tolerance = 1e-3, limit = 20000) {
    let k = 0;
    for (; k < limit; k++) { this.step(); if (k > 50 && this.change < tolerance) break; }
    return k;
  }
}
