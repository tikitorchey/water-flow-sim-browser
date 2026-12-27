// Scheingross, Lamb & Fuller (2019) の水槽実験と同じ傾き・粒・岩の強さで、滝が自然に生まれるかを調べる。
// 平らで均質な岩から始め、マスの細かさや早回しを変え、法則を1つずつ外して結果を比べる。
//   node tools/waterfall-experiment.mjs            すべての条件（4分ほど）
//   node tools/waterfall-experiment.mjs 標準        名前に「標準」を含む条件だけ

import { createChannel, findDrops } from '../src/rock-scenes.js';

const CASES = {
  '標準（マス 2.4 cm）': {},
  '乱数を変える': { seed: 2 },
  'マス 5 cm': { dx: 0.05 },
  'マス 1.6 cm': { dx: 0.016, length: 5 },
  'マス 1.2 cm': { dx: 0.012, length: 4 },
  '早回しを3分の1': { haste: 100 },
  '傾き 6%': { slope: 0.06 },
  '傾き 1%': { slope: 0.01, gravel: 1 },
  '砂利なし': { gravel: 0 },
  '砂利が岩を覆う効果なし': { change: (r) => { r.covered = () => 0; } },
  '小さなくぼみにも水面が沿う': { change: (r) => { r.bridge = () => r.water.z.set(r.top); } },
};
const HOURS = 11.7;

for (const [name, { change, ...options }] of Object.entries(CASES)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  const o = { slope: 0.195, gravel: 3.3, dx: 0.024, length: 7.3, haste: 300, ...options };
  // 幅はマス1つぶん。粒は、幅15 cm の水路に流れる数と同じだけ用意する
  const scene = createChannel({ ...o, width: o.dx, bundle: o.dx / 0.15 }), { water: w, rock: r } = scene;
  change?.(r);
  while (w.time * o.haste < HOURS * 3600) r.step();
  const drops = findDrops(scene, 0), heights = drops.map((d) => d.drop * 100).sort((a, b) => a - b);
  const gap = drops.length > 1 ? ((drops.at(-1).pool - drops[0].pool) * w.dx) / (drops.length - 1) : NaN;
  console.log(`${name}: 段差 ${drops.length}、間隔 ${gap.toFixed(2)} m、落差の中央値 ${(heights[heights.length >> 1] ?? 0).toFixed(0)} cm、最大 ${(heights.at(-1) ?? 0).toFixed(0)} cm、平均の削れ ${((r.worn / (w.nx * w.dx ** 2)) * 100).toFixed(1)} cm`);
}
