// 谷の滝と滝つぼを、現実の観察・実測と比べる。
//   node tools/plunge-reality.mjs            すべて（2分ほど）
//   node tools/plunge-reality.mjs 深さ        名前に「深さ」を含む比較だけ
//
// 滝つぼの深さ: 自由に落ちる水がつくる最終的な掘れの深さの実験式（Veronese, 1937）
//   下の水面から掘れた底までの深さ Ys = 1.90 H^0.225 q^0.54（m、H は上下の水面の落差 m、q は幅1 mあたりの流量 m²/s）
//   土砂が流れ込まない条件の式なので、砂利が少ない谷に近い。砂利が多いと、滝つぼは砂利で埋まって浅くなるはず。

import { createValley } from '../src/linked-scenes.js';

const YEAR = 3.156e7;
const only = process.argv[2];

/** 谷底（各断面でいちばん低い岩）の、いちばん大きな1マスの落差と、その前後3マスの落差 */
function step({ water: w, sediment: s, nx, ny }) {
  const f = Array.from({ length: ny }, (_, y) => { let a = Infinity; for (let x = 0; x < nx; x++) a = Math.min(a, s.rock[w.at(x, y)]); return a; });
  let best = 0, at = 10;
  for (let y = 10; y < ny - 5; y++) if (f[y] - f[y + 1] > best) { best = f[y] - f[y + 1]; at = y; }
  return { one: best, three: f[at - 1] - f[at + 2], at };
}

/** いちばん流量の多い滝（水面の落差1 m以上） */
function mainFall({ water: w, sediment: s, falls: F }) {
  let best = -1, most = 0;
  for (let i = 0; i < s.rock.length; i++) { const q = Math.hypot(s.qx[i], s.qy[i]); if (F.drop[i] > 1 && q > most) { most = q; best = i; } }
  if (best < 0) return null;
  const j = F.by[best];
  return { H: F.drop[best], q: most, depth: w.z[j] + w.h[j] - s.rock[j] };
}

const CHECKS = {
  '滝つぼの深さ（Veronese の式）': () => {
    for (const supply of [0.01, 0.05]) {
      const v = createValley({ rock: 'layers', supply, rockHaste: 3000 }), ratios = [];
      for (let t = 10; t <= 40; t += 5) {
        while (v.bedrock.time < t * YEAR) v.sediment.step();
        const m = mainFall(v);
        if (!m) continue;
        const want = 1.9 * m.H ** 0.225 * m.q ** 0.54;
        ratios.push(m.depth / want);
        console.log(`  砂利 ${supply} m³/s、${t}年: 落差 ${m.H.toFixed(1)} m、流量 ${m.q.toFixed(1)} m²/s、深さ ${m.depth.toFixed(1)} m（式 ${want.toFixed(1)} m、${(m.depth / want).toFixed(2)}倍）`);
      }
      const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
      console.log(`  → 砂利 ${supply} m³/s: 平均 ${mean.toFixed(2)}倍（${Math.min(...ratios).toFixed(2)}〜${Math.max(...ratios).toFixed(2)}）`);
    }
  },
  '段の形と後退（滝あり・なし）': () => {
    for (const falls of [{}, null]) {
      const v = createValley({ rock: 'layers', rockHaste: 3000, falls }), line = [];
      for (let t = 10; t <= 40; t += 10) {
        while (v.bedrock.time < t * YEAR) v.sediment.step();
        const s = step(v);
        line.push(`${t}年 ${(s.at * v.dx).toFixed(0)} m地点で1マス ${s.one.toFixed(1)} m／3マス ${s.three.toFixed(1)} m`);
      }
      console.log(`  ${falls ? '滝あり' : '滝なし'}: ${line.join('、')}`);
    }
  },
  '均質な岩のゆるい谷': () => {
    const v = createValley({ rock: 'even', rockHaste: 3000 });
    while (v.bedrock.time < 30 * YEAR) v.sediment.step();
    const s = step(v);
    console.log(`  30年: いちばん大きな1マスの落差 ${s.one.toFixed(1)} m、裏の崩れ ${v.falls.falls}回`);
  },
};

for (const [name, run] of Object.entries(CHECKS)) {
  if (only && !name.includes(only)) continue;
  console.log(name);
  run();
}
