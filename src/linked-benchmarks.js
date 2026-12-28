// 水・土砂・岩をつないだ計算の答え合わせ。テストと実験室の両方で使う。
// 理論の線は、どれも計算に書いていない形（覆いの割合、指数関数の減り方）を含む。係数は調整していない。

import { Bedrock, impact } from './bedrock.js';
import { chip } from './rock.js';
import { bedload, CRITICAL, fallSpeed, grip, QUARTZ, Sediment, suspended } from './sediment.js';
import { GRAVITY as g, VISCOSITY, Water } from './water.js';

const WALL = { type: 'wall' };
const SIZE = 0.03, YEAR = 3.156e7;
const worst = (got, want) => Math.max(...got.map((v, i) => Math.abs(v - want[i]))) / Math.max(...want);

/** 傾き slope の岩の水路（1列）。流量 q（m²/s）を上流から入れる */
function channel({ nx = 60, dx = 10, slope = 0.01, q = 3, manning = 0.04, haste = 20, strength = 1e6, toughness = 0, mud = false }) {
  const bed = Float64Array.from({ length: nx }, (_, x) => -slope * x * dx), h = ((q * manning) / Math.sqrt(slope)) ** 0.6;
  const water = new Water({ nx, ny: 1, dx, manning, bed, edges: { north: WALL, south: WALL, west: { type: 'fixed', flow: q }, east: { type: 'open' } } });
  water.fill(() => h, () => q / h);
  const sediment = new Sediment(water, { rock: bed, grains: mud ? [{ size: SIZE }, { size: 3e-5 }] : [{ size: SIZE }], haste });
  const bedrock = new Bedrock(sediment, { strength, haste: 0, toughness });
  const stress = g * h * slope, fall = fallSpeed(SIZE), reynolds = ((Math.sqrt(QUARTZ * g * SIZE) * SIZE) / VISCOSITY) ** 0.6;
  // この流れが運べる砂利（転がる分と浮く分。土砂の計算と同じ式）
  const capacity = bedload(stress, SIZE, QUARTZ, CRITICAL, grip(slope, sediment.repose)) + q * suspended(stress, fall, reynolds);
  // Sklar & Dietrich (2004) の式のうち、送る砂利と覆いを除いた部分（1/秒）
  const pace = 0.08 * QUARTZ * g * (QUARTZ + 1) * 1000 * impact(stress, SIZE, QUARTZ, fall);
  return { water, sediment, bedrock, capacity, pace, dx };
}

export const LINKED_BENCHMARKS = {
  cover: {
    name: '砂利が多すぎても少なすぎても削れない', limit: 0.05, axis: '岩が削れる速さ（m/年、早回し前）', across: '送る砂利（流れが運べる量に対する割合）',
    about: '軟らかい岩（引張強度1 MPa）の水路に、量を変えて砂利を送ります。理論の線は Sklar と Dietrich（2004）の式で、覆いを「1 − 送る量÷運べる量」としたものです。計算には覆いの式を書いておらず、積もった砂利の量から決まります。',
    run() {
      const x = [0.1, 0.3, 0.5, 0.7, 0.9, 1.1], got = [], want = [];
      for (const share of x) {
        const { water: w, sediment: s, bedrock: r, capacity, pace } = channel({});
        s.setFeed([{ x: 0, y: 0, rates: [share * capacity * w.dx] }]);
        while (s.age < 3e5) s.step(); // 積もり方が落ち着くまで、岩は削らずに流す
        r.haste = 1e-3; // 岩の形が変わらない程度の早回しで、削れる速さだけを測る
        let sum = 0, n = 0;
        while (s.age < 4e5) {
          const before = s.rounds;
          s.step();
          if (s.rounds === before) continue;
          for (let c = 20; c < 45; c++) { sum += r.cut[w.at(c, 0)] / (r.haste * s.haste * r.slowed); n++; }
        }
        got.push((sum / n) * YEAR);
        want.push(pace * chip(1e6) * Math.min(share, 1) * capacity * Math.max(0, 1 - share) * YEAR);
      }
      return { error: worst(got, want), plot: { x, got, want } };
    },
  },
  wear: {
    name: '流れるほど減る砂利', limit: 0.03, axis: '流れている砂利（送った量に対する割合）', across: '上流からの距離（km）',
    about: '岩の水路（4 km）に、欠けやすい砂利（引張強度1 MPa）を少なめに送ります。砂利は当たるたびに欠けて泥になるので、流れている量は下流へ指数関数で減るのが正解です（Sternberg の法則）。',
    run() {
      const { water: w, sediment: s, capacity, pace, dx } = channel({ nx: 80, dx: 50, toughness: 1e6, mud: true });
      const fed = 0.3 * capacity;
      s.setFeed([{ x: 0, y: 0, rates: [fed * dx, 0] }]);
      while (s.age < 6e5) s.step();
      const flux = (c) => { const i = w.at(c, 0); return (s.load[0][i] / w.h[i]) * Math.hypot(w.hu[i], w.hv[i]); };
      const x = [], got = [], want = [], rate = pace * chip(1e6), from = flux(2);
      for (let c = 2; c < 76; c += 2) {
        x.push(((c - 2) * dx) / 1000);
        got.push(flux(c) / fed);
        want.push((from / fed) * Math.exp(-rate * (c - 2) * dx));
      }
      return { error: worst(got, want), perKm: 1 - Math.exp(-rate * 1000), plot: { x, got, want } };
    },
  },
};

/** 砂利の強さごとの、1 km 流れたときに欠けて減る割合。流れの強さは cover と同じ */
export function wearPerKm(strength) {
  const { pace } = channel({});
  return 1 - Math.exp(-pace * chip(strength) * 1000);
}
