// 岩の計算の答え合わせ。テストと実験室の両方で使う。
// 沈む石は、粒の動きの計算が正しく解けているかの確認。ほかの2つは、計算に使っていない式との比較で、係数の調整はしていない。

import { chip, drag, Rock } from './rock.js';
import { bedload, fallSpeed } from './sediment.js';
import { GRAVITY as g, Water } from './water.js';

const SIZE = 0.02, CRITICAL = 0.03, EXCESS = 1.65, NU = 1e-6;
const ROUGH = SIZE ** (1 / 6) / 25; // 粒と同じ粗さの川底の、マニングの粗度係数（Strickler の式）
const UNIT = Math.sqrt(EXCESS * g * SIZE);
const wall = { type: 'wall' };

/** 傾き slope、水深 depth の一様な流れ */
function reach(slope, depth, options, cells = 60) {
  const flow = (depth ** (5 / 3) * Math.sqrt(slope)) / ROUGH, dx = 0.1;
  const water = new Water({
    nx: cells, ny: 1, dx, manning: ROUGH, bed: Float64Array.from({ length: cells }, (_, i) => -slope * i * dx),
    edges: { west: { type: 'fixed', depth, flow }, east: { type: 'open' }, north: wall, south: wall },
  });
  water.fill(() => depth, () => flow / depth);
  // 早回しをごく小さくして、岩の形が変わらない状態で勢いだけを測る
  return { water, rock: new Rock(water, { size: SIZE, strength: 7e6, haste: 1e-3, ...options }), shields: (depth * slope) / (EXCESS * SIZE) };
}

/** 平らな岩が削れる速さの理論値（m/秒）。supply は幅1 m あたりの砂利（m²/秒）。Sklar & Dietrich (2004) */
function abrasion(shields, supply, strength) {
  const shear = Math.sqrt(shields * EXCESS * g * SIZE), fall = Math.sqrt((4 * EXCESS * g * SIZE) / (3 * drag(1e4)));
  return 0.04 * EXCESS * g * chip(strength) * 2650 * supply * (shields / CRITICAL - 1) ** -0.52 * (1 - (shear / fall) ** 2) ** 1.5;
}

const worst = (got, want) => Math.max(...got.map((v, i) => Math.abs(v / want[i] - 1)));

export const ROCK_BENCHMARKS = {
  sink: {
    name: '静かな水に沈む石', limit: 0.02, axis: '沈む速さ（m/秒）', across: '石の直径（mm）',
    about: '石を深い水に落とし、一定になった速さを、式（Ferguson と Church、2004）と比べます。石の動きを正しく解けているかの確認です。',
    run() {
      const x = [2, 5, 10, 20, 40, 80], got = [], want = x.map((d) => fallSpeed(d / 1000));
      for (const d of x) {
        const water = new Water({ nx: 3, ny: 1, dx: 1, bed: [0, 0, 0], edges: { west: wall, east: wall, north: wall, south: wall } });
        water.fill(() => 20);
        const rock = new Rock(water, { size: d / 1000, strength: 7e6 });
        rock.add(1, 0, 18, 0, 0, 0, 1);
        for (let t = 0; t < 2; t += 0.02) rock.fly(0.02);
        got.push(-rock.vz[0]);
      }
      return { error: worst(got, want), plot: { x, got, want } };
    },
  },
  hop: {
    name: '跳ねる石が岩をたたく強さ', limit: 0.4, axis: '岩をたたく強さ（無次元）', across: '流れの強さ（石が動き出す強さの何倍か）',
    about: '石を1粒ずつ流れに乗せ、「当たる速さの2乗÷1回で跳ぶ距離」を測ります。理論の線は、水槽で跳ねる石を観測した式（Sklar と Dietrich、2004）です。',
    run() {
      const x = [3, 5, 8, 12, 20], got = [], want = x.map((s) => 0.08 * (s - 1) ** -0.52), speed = [];
      for (const stage of x) {
        const depth = 0.5, shear = Math.sqrt(stage * CRITICAL) * UNIT, cells = 160;
        const flow = (shear * depth ** (1 / 6)) / (ROUGH * Math.sqrt(g));
        const water = new Water({ nx: cells, ny: 1, dx: 0.05, bed: new Float64Array(cells), manning: ROUGH });
        water.fill(() => depth, () => flow);
        const rock = new Rock(water, { size: SIZE, strength: 7e6, haste: 0 });
        rock.setFeed([{ x: 0, y: 0, rate: 40 * rock.grain }]);
        let sum = 0, n = 0;
        for (let k = 0; k < 1600; k++) {
          rock.launch(0.01); rock.fly(0.01);
          if (k < 700) continue;
          rock.stats ??= { hops: 0, length: 0, height: 0, hit: 0, into: 0, into2: 0 };
          for (let i = 0; i < rock.count; i++) if (rock.px[i] > 4) { sum += rock.vx[i]; n++; }
        }
        got.push(rock.stats.into2 / rock.stats.length / (EXCESS * g));
        speed.push(sum / n / UNIT / (1.56 * (stage - 1) ** 0.56));
      }
      return { error: worst(got, want), speed, plot: { x, got, want } };
    },
  },
  tools: {
    name: '砂利が増えると、岩は速く削れる', limit: 0.2, axis: '岩が削れる速さ（mm/年）', across: '送る砂利（幅1 mあたり kg/秒）',
    about: '硬い岩（引張強度7 MPa）の平らな川底に、少なめの砂利を送ります。理論は Sklar と Dietrich（2004）の式です。',
    run() {
      const x = [0.05, 0.1, 0.2, 0.3], got = [], want = [], slope = 0.02, depth = 0.25;
      for (const mass of x) {
        const { water, rock, shields } = reach(slope, depth, { bundle: 0.1 }), first = 20, last = 56;
        rock.setFeed([{ x: 1, y: 0, rate: (mass / 2650) * water.dx, spread: 1 }]);
        const energy = () => { let s = 0; for (let c = first; c < last; c++) s += rock.hits[water.at(c, 0)]; return s; };
        while (water.time < 10) rock.step();
        const before = energy(), start = water.time;
        while (water.time < 40) rock.step();
        const year = 3.156e7 * 1000;
        got.push(((energy() - before) * chip(7e6) * year) / ((last - first) * water.dx ** 2) / (water.time - start));
        want.push(abrasion(shields, mass / 2650, 7e6) * year);
      }
      return { error: worst(got, want), plot: { x, got, want } };
    },
  },
};

/** 砂利に覆われた川底で、流れが運ぶ砂利の量。実験式（Wong & Parker, 2006）との比を返す */
export function gravelCapacity(slope, depth) {
  const { water, rock, shields } = reach(slope, depth, { bundle: 0.5 });
  const known = bedload(depth * slope * g, SIZE);
  rock.cover(() => 0.05); water.z.set(rock.top);
  rock.setFeed([{ x: 1, y: 0, rate: known * water.dx, spread: 1 }]);
  let sum = 0, n = 0;
  while (water.time < 25) {
    rock.step();
    if (water.time < 5) continue;
    n++;
    for (let k = 0; k < rock.count; k++) if (rock.px[k] > 2 && rock.px[k] < 5) sum += (rock.many[k] * rock.grain * rock.vx[k]) / 3 / water.dx;
  }
  return { shields, ratio: sum / n / known };
}
