// 水の中の砂利の動きと、砂利が岩を削る計算。水は axiflow.js に任せる。単位は SI。
//
// 砂利は1粒ずつ追う。粒が岩に当たるたびに、ぶつかった勢いの分だけ、当たった場所の岩が減る。
// 「滝つぼ」「甌穴」の形や深さを決める式はない。

import { AxiFlow } from './axiflow.js';

export const GRAVITY = 9.81, NU = 1e-6;
export const GRAIN_DENSITY = 2650, S = 2.65, R = 1.65;
/** 岩1 m³ を砕くのに要る仕事の係数（Pa）。Scheingross & Lamb (2017) と同じ値で、実験に合わせて動かさない */
export const ROCK_WORK = 5e4;
const SPLASH = 0.5; // 粒が動くとき、一緒に動かされる水（付加質量）
const PACKING = 0.6; // 積もった砂利のうち、粒が占める割合
const BOUNCE = 0.7; // 水の影響がないときの跳ね返りの割合
const FRICTION = 0.4;
const SOFT_HIT = 75; // ストークス数がこれより小さい衝突は、水がクッションになって岩を削らない
const STILL = 0.045; // 粒が動き出す、流れの力の目安（シールズ数）

/** 沈む速さ（Ferguson & Church, 2004）。天然の角ばった粒 */
export const fallSpeed = (d) => (R * GRAVITY * d * d) / (18 * NU + Math.sqrt(0.75 * R * GRAVITY * d ** 3));

/** 速さ s で水に押される力（粒の体積と水の密度で割った加速度）。沈む速さの式と同じ抵抗 */
export function dragForce(s, d) {
  const a = Math.sqrt(0.75 * d ** 3) * s, root = (a + Math.sqrt(a * a + 72 * d * d * NU * s)) / (2 * d * d);
  return root * root;
}

/** 質量 m の粒1個が、速さ s で岩に当たって削る体積 */
export const chip = (d, s, strength) => (GRAIN_DENSITY * ROCK_WORK / (strength * strength)) * (Math.PI / 6) * d ** 3 * s * s;
export const stokes = (d, s) => (S * s * d) / (9 * NU);

/** 毎回同じ並びになる乱数 */
export function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class Grinder {
  /**
   * nr, nz, dx: 計算の範囲。岩の上面は、下から rockRows 段目
   * flow: AxiFlow に渡す設定（nu, inlet, lid など）
   * size: 粒の直径。feed: 1秒に送る粒の体積（m³/s）。strength: 岩の引っぱり強さ（Pa）
   * enter(rnd): 粒が入る場所と速さ [r, z, 下向きの速さ]
   * closed: 上の面が水面なら true（粒は出ない）。川底の穴なら false（出た粒は川が運び去る）
   * each: 計算する1粒で、本物の何粒分を代表させるか
   * pace: 岩の面がこの速さ（m/s）で進むように、岩の減り方を早回しする。haste を渡すと倍率を固定する
   */
  constructor({ nr, nz, dx, rockRows, flow, size, feed, strength, enter, closed, pace = 3e-4, haste = null, seed = 1, limit = 30000, each = 1, maxHaste = 1e9 }) {
    Object.assign(this, { nr, nz, dx, rockRows, each, size, feed, strength, enter, closed, pace, fixed: haste, limit, maxHaste });
    this.flow = new AxiFlow({ nr, nz, dx, rough: size / 30, openFrom: closed ? rockRows : nz, ...flow });
    const n = nr * nz;
    this.rock = new Float64Array(n); // マスのうち岩が占める割合
    for (let c = 0; c < rockRows * nr; c++) this.rock[c] = 1;
    this.first = Float64Array.from(this.rock);
    this.gap = new Float64Array(n); // 岩の面までの距離。岩の中は負
    this.bed = new Uint8Array(n); // 砂利で埋まったマス
    this.pile = new Float64Array(n); this.cover = new Float64Array(n);
    this.pos = new Float64Array(limit * 3); this.vel = new Float64Array(limit * 3); this.eddy = new Float64Array(limit * 3);
    this.rest = new Uint8Array(limit); this.count = 0;
    this.volume = each * (Math.PI / 6) * size ** 3; this.rnd = random(seed);
    this.fall = fallSpeed(size);
    this.time = 0; this.age = 0; this.haste = haste ?? 1; this.owed = 0; this.steps = 0;
    this.fed = 0; this.left = 0; this.eroded = 0; this.hits = 0;
    this.recent = 0; this.recentTime = 0; this.hardest = 0;
    this.reshape(); this.sort(); this.edge();
  }

  /** 岩の形を決める。f は、岩なら true */
  carve(f) {
    const { nr, nz, dx, rock } = this;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nr; i++) {
      let s = 0;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) s += k < this.rockRows && f((i + (a + 0.5) / 4) * dx, (k + (b + 0.5) / 4 - this.rockRows) * dx) ? 1 : 0;
      rock[k * nr + i] = s / 16;
    }
    this.first.set(rock);
    this.reshape();
  }

  normal() { let a, b, q; do { a = 2 * this.rnd() - 1; b = 2 * this.rnd() - 1; q = a * a + b * b; } while (q >= 1 || q === 0); return a * Math.sqrt((-2 * Math.log(q)) / q); }

  /** 岩の割合から、岩の面までの距離を求める（高速スイープ法） */
  reshape() {
    const { nr, nz, dx, rock, gap } = this, far = 1e3;
    for (let c = 0; c < gap.length; c++) gap[c] = far;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i, a = rock[c] - 0.5;
        // 隣と岩・水が入れ替わる所の、半端な位置まで測る
        let gr = far, gz = far;
        for (let side = 0; side < 4; side++) {
          if (side === 0 ? i === 0 : side === 1 ? i === nr - 1 : side === 2 ? k === 0 : k === nz - 1) continue;
          const b = rock[c + (side === 0 ? -1 : side === 1 ? 1 : side === 2 ? -nr : nr)] - 0.5;
          if (a * b > 0 || a === b) continue;
          const l = (dx * Math.abs(a)) / Math.abs(a - b);
          if (side < 2) { if (l < gr) gr = l; } else if (l < gz) gz = l;
        }
        if (gr < far || gz < far) gap[c] = gr < far && gz < far ? (gr * gz) / Math.max(1e-12, Math.hypot(gr, gz)) : Math.min(gr, gz);
      }
    }
    const known = this.known ??= new Uint8Array(gap.length);
    for (let c = 0; c < gap.length; c++) known[c] = gap[c] < far ? 1 : 0;
    for (let round = 0; round < 4; round++) {
      const kk = round & 1, ii = round >> 1;
      for (let y = 0; y < nz; y++) {
        const k = kk ? nz - 1 - y : y;
        for (let x = 0; x < nr; x++) {
          const i = ii ? nr - 1 - x : x, c = k * nr + i;
          if (known[c]) continue;
          const a = Math.min(i > 0 ? gap[c - 1] : far, i < nr - 1 ? gap[c + 1] : far), b = Math.min(k > 0 ? gap[c - nr] : far, k < nz - 1 ? gap[c + nr] : far);
          const d = Math.abs(a - b) >= dx ? Math.min(a, b) + dx : (a + b + Math.sqrt(2 * dx * dx - (a - b) ** 2)) / 2;
          if (d < gap[c]) gap[c] = d;
        }
      }
    }
    for (let c = 0; c < gap.length; c++) if (rock[c] > 0.5) gap[c] = -gap[c];
    this.wall();
  }

  /** 水の計算に、岩と、砂利で埋まった所を伝える。形が変わったときだけ流れを解き直す */
  wall() {
    const { rock, bed, flow } = this;
    let changed = false;
    for (let c = 0; c < rock.length; c++) { const s = rock[c] > 0.5 || bed[c] ? 1 : 0; if (s !== flow.solid[c]) { flow.solid[c] = s; changed = true; } }
    if (changed) flow.refresh();
  }

  /** 岩の面までの距離と、面の向き */
  probe(r, z) {
    const { nr, nz, dx, gap } = this;
    const x = r / dx - 0.5, y = z / dx - 0.5, i = Math.max(0, Math.min(nr - 2, Math.floor(x))), k = Math.max(0, Math.min(nz - 2, Math.floor(y)));
    const a = Math.max(0, Math.min(1, x - i)), b = Math.max(0, Math.min(1, y - k)), c = k * nr + i;
    const g0 = gap[c], g1 = gap[c + 1], g2 = gap[c + nr], g3 = gap[c + nr + 1];
    this.dr = ((g1 - g0) * (1 - b) + (g3 - g2) * b) * (x < 0 ? 0 : 1);
    this.dz = (g2 - g0) * (1 - a) + (g3 - g1) * a;
    const l = Math.hypot(this.dr, this.dz);
    if (l > 1e-12) { this.dr /= l; this.dz /= l; } else { this.dr = 0; this.dz = 1; }
    return (g0 * (1 - a) + g1 * a) * (1 - b) + (g2 * (1 - a) + g3 * a) * b;
  }

  /** 粒の体積と、岩の面を覆う割合を数え、砂利で埋まったマスを決める */
  sort() {
    const { nr, nz, dx, pos, vel, count, size, pile, cover, bed, rock, volume, gap, fall } = this;
    const calm = this.calm ??= new Float64Array(pile.length);
    pile.fill(0); calm.fill(0); const now = this.now ??= new Float64Array(cover.length); now.fill(0);
    const half = Math.max(1, size / dx) / 2, side = Math.max(0.5, size / dx), area = this.each * (Math.PI / 4) * size * size;
    for (let g = 0; g < count; g++) {
      const r = Math.hypot(pos[3 * g], pos[3 * g + 1]) / dx, z = pos[3 * g + 2] / dx, near = this.probe(r * dx, z * dx) < 1.5 * size;
      const i0 = Math.max(0, Math.floor(r - side)), i1 = Math.min(nr - 1, Math.floor(r + side)), k0 = Math.max(0, Math.floor(z - half)), k1 = Math.min(nz - 1, Math.floor(z + half));
      const slow = Math.hypot(vel[3 * g], vel[3 * g + 1], vel[3 * g + 2]) < fall;
      let sum = 0;
      for (let pass = 0; pass < 2; pass++) {
        for (let k = k0; k <= k1; k++) {
          const wz = Math.min(k + 1, z + half) - Math.max(k, z - half);
          for (let i = i0; i <= i1; i++) {
            const c = k * nr + i;
            if (rock[c] > 0.5) continue;
            // 軸のまわりに均した密度。体積は輪の大きさに比例して分ける
            const w = wz * (Math.min(i + 1, r + side) - Math.max(i, r - side)) * (i + 0.5);
            if (pass === 0) sum += w; else { pile[c] += (volume * w) / sum; if (slow) calm[c] += (volume * w) / sum; if (near) now[c] += (area * w) / sum; }
          }
        }
        if (sum <= 0) break;
      }
    }
    let changed = false;
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nr; i++) {
        const c = k * nr + i, ring = 2 * Math.PI * (i + 0.5) * dx * dx;
        pile[c] /= ring * dx;
        // 飛び回っている粒は数えない。沈む速さより遅い粒が詰まったとき、積もったとみなす
        const full = rock[c] <= 0.5 && calm[c] / (ring * dx) > (bed[c] ? 0.8 : 1) * PACKING * (1 - rock[c]) && (k === 0 || rock[c - nr] > 0.5 || bed[c - nr]) ? 1 : 0;
        if (full !== bed[c]) { bed[c] = full; changed = true; }
        // 面から 1.5 粒の範囲にある粒が、岩を隠す割合
        const band = Math.max(1, 1.5 * size / dx);
        const seen = gap[c] < 1.5 * size + dx ? now[c] / (ring / band) : 0;
        cover[c] += (seen - cover[c]) * 0.1;
      }
    }
    if (changed) this.wall();
  }

  /** 当たった所の岩を減らす */
  wear(r, z, amount) {
    const { nr, nz, dx, rock, size } = this;
    const h = Math.max(dx, size / 2), i0 = Math.max(0, Math.floor((r - h) / dx)), i1 = Math.min(nr - 1, Math.floor((r + h) / dx)), k0 = Math.max(1, Math.floor((z - h) / dx)), k1 = Math.min(nz - 1, Math.floor((z + h) / dx)); // いちばん下の段は削れない台
    let left = amount;
    for (let round = 0; round < 3 && left > amount * 1e-6; round++) {
      let sum = 0;
      for (let pass = 0; pass < 2; pass++) {
        const share = left / sum;
        for (let k = k0; k <= k1; k++) {
          for (let i = i0; i <= i1; i++) {
            const c = k * nr + i;
            if (rock[c] <= 0) continue;
            // 水に触れている岩だけが減る
            const wet = (k < nz - 1 && rock[c + nr] < 0.5) || (k > 0 && rock[c - nr] < 0.5) || (i > 0 && rock[c - 1] < 0.5) || (i < nr - 1 && rock[c + 1] < 0.5) || rock[c] <= 0.5;
            if (!wet) continue;
            const q = 1 - Math.hypot((i + 0.5) * dx - r, (k + 0.5) * dx - z) / (1.5 * h);
            if (q <= 0) continue;
            const w = q * (i + 0.5), ring = 2 * Math.PI * (i + 0.5) * dx ** 3;
            if (pass === 0) sum += w;
            else { const cut = Math.min(rock[c], (share * w) / ring); rock[c] -= cut; left -= cut * ring; }
          }
        }
        if (sum <= 0) return amount - left;
      }
    }
    return amount - left;
  }

  /** 流れを1回、必要なら解き直す */
  stir() {
    const { flow } = this;
    if (flow.change === Infinity) this.stirred = this.stirred === undefined ? 0 : Math.min(this.stirred, 1200);
    // 落ち着いた流れは解き直さない。形が同じなのに1〜2%揺れ続ける流れは、5回に1回だけ進める
    if (flow.change < 2e-3 || (this.stirred > 1500 && this.steps % 5)) return false;
    flow.step();
    if (this.stirred++ % 4 === 0 || flow.change < 2e-3) flow.analyse();
    return true;
  }

  step() {
    this.stir();
    const { flow, nr, nz, dx, size: d, pos, vel, eddy, rest, volume, rnd, bed, rock, cover, rockRows } = this;
    const dt = Math.min(flow.dt || flow.stableStep(), 0.05 * Math.sqrt(d / GRAVITY) + 2e-4, d / 15);
    if (this.fixed === null) this.tune();
    const { haste } = this, mass = S + SPLASH, u = flow.u, w = flow.w, n1 = nr + 1, edge = nr * dx, roof = nz * dx;
    // 新しい粒
    this.owed += (this.feed * dt) / volume;
    while (this.owed >= 1 && this.count < this.limit) {
      this.owed--;
      const g = this.count++, [r, z, s] = this.enter(rnd), a = 2 * Math.PI * rnd();
      pos.set([r * Math.cos(a), r * Math.sin(a), z], 3 * g); vel.set([0, 0, -s], 3 * g); eddy.fill(0, 3 * g, 3 * g + 3); rest[g] = 0;
      this.fed++;
    }
    for (let g = 0; g < this.count; g++) {
      const j = 3 * g;
      let x = pos[j], y = pos[j + 1], z = pos[j + 2], r = Math.hypot(x, y);
      const i = Math.min(nr - 1, Math.floor(r / dx)), k = Math.max(0, Math.min(nz - 1, Math.floor(z / dx))), c = k * nr + i;
      const above = k < nz - 1 ? c + nr : -1;
      if (bed[c]) {
        // 埋まっている粒は動かない。いちばん上の粒だけ、流れが強ければ跳ね出す
        vel[j] = vel[j + 1] = vel[j + 2] = 0; rest[g] = 1;
        if (above >= 0 && !bed[above] && rock[above] <= 0.5 && this.lift(this.scrub(above, i), dt)) { pos[j + 2] = (k + 1) * dx + d / 2; vel[j + 2] = this.jump(this.scrub(above, i)); rest[g] = 0; }
        continue;
      }
      const cx = r > 1e-9 ? x / r : 1, cy = r > 1e-9 ? y / r : 0;
      // 粒の場所の水の動き
      const fr = Math.min(r / dx, nr - 1e-6), fz = Math.min(Math.max(z / dx, 0), nz - 1e-6);
      const ir = Math.floor(fr), kr = Math.max(0, Math.min(nz - 2, Math.floor(fz - 0.5))), ar = fr - ir, br = Math.max(0, Math.min(1, fz - 0.5 - kr));
      const iz = Math.max(0, Math.min(nr - 2, Math.floor(fr - 0.5))), kz = Math.floor(fz), az = Math.max(0, Math.min(1, fr - 0.5 - iz)), bz = fz - kz;
      const onU = (a) => (a[kr * n1 + ir] * (1 - ar) + a[kr * n1 + ir + 1] * ar) * (1 - br) + (a[(kr + 1) * n1 + ir] * (1 - ar) + a[(kr + 1) * n1 + ir + 1] * ar) * br;
      const onW = (a) => (a[kz * nr + iz] * (1 - az) + a[kz * nr + iz + 1] * az) * (1 - bz) + (a[(kz + 1) * nr + iz] * (1 - az) + a[(kz + 1) * nr + iz + 1] * az) * bz;
      const ur = onU(u), uz = onW(w), ut = flow.v[c] * (i === 0 ? r / (0.5 * dx) : 1), pr = onU(flow.gu), pz = onW(flow.gw);
      // 乱れ。強さは流れのずれから決まる（生まれる乱れと消える乱れのつり合い）
      const us = flow.ustar[c], rate = Math.max(flow.shear[c], us > 0 ? us / (0.4 * dx) : 0), energy = Math.max((flow.nc[k] * flow.shear[c]) / 0.3, (us * us) / 0.3);
      if (energy > 1e-12) {
        const keep = Math.exp(-dt * rate), kick = Math.sqrt((2 / 3) * energy * (1 - keep * keep));
        for (let q = 0; q < 3; q++) eddy[j + q] = eddy[j + q] * keep + kick * this.normal();
      }
      const fx = ur * cx - ut * cy + eddy[j], fy = ur * cy + ut * cx + eddy[j + 1], fw = uz + eddy[j + 2];
      const sx = fx - vel[j], sy = fy - vel[j + 1], sz = fw - vel[j + 2], slip = Math.hypot(sx, sy, sz);
      const pull = slip > 1e-9 ? dragForce(slip, d) / slip / mass : 0, h = 1 / (1 + dt * pull), press = (1 + SPLASH) / mass;
      vel[j] = (vel[j] + dt * (pull * fx + press * pr * cx)) * h;
      vel[j + 1] = (vel[j + 1] + dt * (pull * fy + press * pr * cy)) * h;
      vel[j + 2] = (vel[j + 2] + dt * (pull * fw + press * pz - (R * GRAVITY) / mass)) * h;
      x += dt * vel[j]; y += dt * vel[j + 1]; z += dt * vel[j + 2]; r = Math.hypot(x, y);
      // 出ていく粒
      if (r >= edge || (this.closed && z > rockRows * dx && r > this.rim) || (!this.closed && z > rockRows * dx) || z < 0) { this.drop(g--); continue; }
      if (z > roof - d / 2 && this.closed) { z = roof - d / 2; if (vel[j + 2] > 0) vel[j + 2] = 0; }
      const lying = rest[g]; rest[g] = 0;
      // 積もった砂利に乗る
      const ni = Math.min(nr - 1, Math.floor(r / dx)), nk = Math.min(nz - 1, Math.floor(z / dx)), nc = nk * nr + ni;
      if (bed[nc]) {
        let t = nk; while (t < nz - 1 && bed[t * nr + ni]) t++;
        // 隣が2段以上低ければ、そちらへ転げ落ちる
        let to = ni;
        for (const q of rnd() < 0.5 ? [ni - 1, ni + 1] : [ni + 1, ni - 1]) if (q >= 0 && q < nr && t >= 2 && !bed[(t - 1) * nr + q] && !flow.solid[(t - 1) * nr + q] && !flow.solid[(t - 2) * nr + q]) { to = q; break; }
        if (to !== ni) { const m = ((to + rnd()) * dx) / Math.max(r, 1e-9); x *= m; y *= m; }
        if (rock[t * nr + ni] > 0.5) t--;
        z = (t + 0.05) * dx;
        vel[j] *= 0.3; vel[j + 1] *= 0.3; vel[j + 2] = 0; rest[g] = 1;
      }
      // 岩に当たる
      r = Math.hypot(x, y);
      const gap = this.probe(r, z);
      // 横たわった粒は、岩の面についていく。早回しで下がる床に落ち続けて、岩を掘ることはない
      if (gap < d / 2 || (lying && gap < d / 2 + dx)) {
        const nx = r > 1e-9 ? (this.dr * x) / r : this.dr, ny = r > 1e-9 ? (this.dr * y) / r : 0, nz2 = this.dz, zr = this.dr;
        const into = -(vel[j] * nx + vel[j + 1] * ny + vel[j + 2] * nz2);
        if (into > 0) {
          const st = stokes(d, into);
          if (st > SOFT_HIT && !lying) {
            const hit = r - (zr * d) / 2, hz = z - (nz2 * d) / 2, open = Math.exp(-cover[c]);
            const bite = this.each * chip(d, into, this.strength), cut = this.wear(Math.abs(hit), hz, bite * open * haste);
            const reach = Math.max(dx, d / 2), share = bite / (2 * Math.PI * Math.max(Math.abs(hit), reach) * reach * reach);
            if (share > this.hardest) this.hardest = share;
            this.eroded += cut; this.recent += cut / haste; this.hits++;
          }
          const e = Math.max(0, BOUNCE * (1 - 10 / st)), tx = vel[j] + into * nx, ty = vel[j + 1] + into * ny, tz = vel[j + 2] + into * nz2, t = Math.hypot(tx, ty, tz);
          const slow = t > 1e-9 ? Math.max(0, 1 - Math.min((FRICTION * (1 + e) * into) / t, 2 / 7)) : 0;
          rest[g] = e * into < 0.1 * this.fall ? 1 : 0;
          vel[j] = tx * slow + e * into * nx; vel[j + 1] = ty * slow + e * into * ny; vel[j + 2] = tz * slow + e * into * nz2;
          // 面に沿って転がる粒は、流れの強さに応じてときどき跳ねる
          if (rest[g] && this.lift(this.scrub(c, i), dt)) { const up = this.jump(this.scrub(c, i)); vel[j] += up * nx; vel[j + 1] += up * ny; vel[j + 2] += up * nz2; rest[g] = 0; }
        }
        const push = lying && gap > d / 2 && into <= 0 ? 0 : Math.min(d / 2 - gap, dx);
        x += push * nx; y += push * ny; z += push * nz2;
      }
      pos[j] = x; pos[j + 1] = y; pos[j + 2] = z;
    }
    this.time += dt; this.age += dt * haste; this.recentTime += dt;
    if (++this.steps % 20 === 0) { this.reshape(); this.sort(); this.edge(); }
    return dt;
  }

  /** 滝つぼのふちを越えて岩の上へ出た粒は、下流の斜面を流れ去るとみなす */
  edge() { this.rim = Math.max(this.shape().mouth, this.reach ?? 0) + 2 * this.size; }

  /**
   * 止まった粒が、この間に跳ね出すか。巻き上がる量は van Rijn（1984）の式で、強い流れでは
   * 増え方が鈍るという修正（van Rijn ら、2019）を入れてある
   */
  lift(us, dt) {
    const { size: d } = this, t = (us * us) / (R * GRAVITY * d);
    if (t <= STILL) return false;
    const rate = 0.00033 * (d * Math.cbrt((R * GRAVITY) / (NU * NU))) ** 0.3 * (t / STILL - 1) ** 1.5 * Math.sqrt(R * GRAVITY * d) / Math.max(1, t);
    return this.rnd() < (rate * dt) / (0.4 * d);
  }

  /** 粒の幅の中で、いちばん強い底の摩擦速度 */
  scrub(c, i) {
    const a = this.flow.ustar, n = Math.max(1, Math.round(this.size / 2 / this.dx));
    let m = a[c];
    for (let q = 1; q <= n; q++) { if (i - q >= 0 && a[c - q] > m) m = a[c - q]; if (i + q < this.nr && a[c + q] > m) m = a[c + q]; }
    return m;
  }

  /** 跳ね出す速さ。跳ぶ高さが 1.44 d (τ/τc - 1)^0.5 になる速さ（Sklar & Dietrich, 2004） */
  jump(us) {
    const t = (us * us) / (R * GRAVITY * this.size) / STILL - 1;
    return t <= 0 ? 0 : Math.sqrt(((2 * R * GRAVITY) / (S + SPLASH)) * 1.44 * this.size * Math.sqrt(t));
  }

  drop(g) {
    const last = --this.count;
    this.left++;
    if (g === last) return;
    this.pos.copyWithin(3 * g, 3 * last, 3 * last + 3); this.vel.copyWithin(3 * g, 3 * last, 3 * last + 3); this.eddy.copyWithin(3 * g, 3 * last, 3 * last + 3); this.rest[g] = this.rest[last];
  }

  /**
   * 岩の減る速さに合わせて、早回しの倍率を決める。次の2つで抑える
   * - 砂利の出入りが釣り合っていないとき（たまる・はけるは早回しできないので、落ち着くのを待つ）
   * - 1回の衝突で減る岩が、マスに比べて大きくなるとき
   */
  tune() {
    if (this.recentTime < 0.25) return;
    const s = this.shape(), area = Math.PI * s.radius ** 2 + 2 * Math.PI * s.radius * s.depth, speed = this.recent / this.recentTime / Math.max(area, this.dx * this.dx);
    this.speed = this.speed === undefined ? speed : this.speed + 0.3 * (speed - this.speed);
    if (this.time > 10) this.peak = Math.max(this.peak ?? 0, this.speed);
    const expected = (this.feed * this.recentTime) / this.volume, drift = expected > 0 ? (this.count - (this.held ?? 0)) / expected : 0;
    this.held = this.count;
    // 1秒ほどで均した、たまり方の割合
    this.drift = (this.drift ?? 1) * 0.85 + drift * 0.15;
    const noise = 1.5 / Math.sqrt(Math.max(1, expected * 7)); // 粒が少ないときの、偶然のばらつき
    const calm = 1 / (1 + (Math.max(0, Math.abs(this.drift) - noise) / 0.1) ** 2), gentle = 0.2 / Math.max(this.hardest, 1e-30);
    this.hardest *= 0.9;
    this.haste = Math.max(1, Math.min(this.maxHaste, this.haste * 1.5, gentle, (calm * this.pace) / Math.max(this.speed, 1e-15)));
    this.recent = this.recentTime = 0;
  }

  /** 削れる速さが、最盛期に比べてこの割合を切ったら、育ち終わったとみなす */
  finished(share = 5e-4) { return this.time > 60 && this.speed < (this.peak ?? 0) * share; }

  /** できた穴の大きさ。最初の形から測るのではなく、岩の上面から測る */
  shape() {
    const { nr, nz, dx, rock, bed, rockRows } = this;
    let depth = 0, floor = 0, empty = 0;
    for (let i = 0; i < nr; i++) {
      let open = 0, k = rockRows - 1;
      for (; k >= 0; k--) { open += 1 - rock[k * nr + i]; if (rock[k * nr + i] > 0.99) break; }
      if (open * dx > depth) depth = open * dx;
    }
    let mouth = 0, wide = 0;
    for (let k = 0; k < rockRows; k++) {
      let s = 0;
      for (let i = 0; i < nr; i++) s += (1 - rock[k * nr + i]) * (2 * i + 1);
      const radius = Math.sqrt(s) * dx; empty += Math.PI * radius * radius * dx;
      if (k === rockRows - 1) mouth = radius;
      if (radius > wide) wide = radius;
    }
    let k = rockRows - 1; while (k >= 0 && !bed[k * nr] && rock[k * nr] <= 0.5) k--;
    floor = (rockRows - 1 - k) * dx;
    /** depth: 岩の底まで、sand: 積もった砂利の上面まで、radius: 体積から求めた平均の半径（実験と同じ測り方）、mouth: 口の半径 */
    return { depth, sand: Math.min(depth, floor), radius: depth > 0 ? Math.sqrt(empty / (Math.PI * depth)) : 0, mouth, wide, volume: empty };
  }
}
