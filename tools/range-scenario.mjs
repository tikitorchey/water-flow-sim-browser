// 山脈を下ごしらえしてから、海面の上下を数万年与え、川の縦の形と海岸の平野の堆積を、海面が動かない場合と比べる。
//   node tools/range-scenario.mjs [刻み（年）]
//   SPIN=400000 で下ごしらえの年数、FALL=80 で海面の下がる量（m）
import { createRange } from '../src/range-scenes.js';

const dt = Number(process.argv[2] ?? 100), spin = Number(process.env.SPIN ?? 400000), fall = Number(process.env.FALL ?? 80);
const YRS = 40000;
// 海面: 0 年から 2万年かけて fall m 下がり、1万年で戻り、あとは動かない（氷期の終わりを縮めた形）
const sea = (t) => (t < 0 ? 0 : t < 20000 ? -fall * (t / 20000) : t < 30000 ? -fall * (1 - (t - 20000) / 10000) : 0);
const begin = performance.now();
const make = () => { const r = createRange(); r.run(spin, Number(process.env.SPINDT ?? 500)); return r; };
const a = make(); // 海面が動く
const spun = (performance.now() - begin) / 1000;
const b = createRange({ height: a.z }); b.soil.set(a.soil); b.rocks(); b.route(); // 海面が動かない（同じ地形から）
const t0 = a.time; a.base = (t) => sea(t - t0); b.time = a.time;
const { nx, ny, dx } = a;
// いちばん大きな川の筋: 海へ出るマスのうち集水面積が最大のマスから、いちばん広い流れ込みをたどる
function trunk(r) {
  r.route();
  let mouth = -1, best = 0;
  for (let x = 0; x < nx; x++) { const i = (ny - 2) * nx + x; if (r.area[i] > best) { best = r.area[i]; mouth = i; } }
  const path = [mouth];
  for (;;) {
    const i = path[path.length - 1]; let up = -1, most = 0;
    for (let j = 0; j < r.z.length; j++) if ((r.first[j] === i || r.second[j] === i) && r.area[j] > most) { most = r.area[j]; up = j; }
    if (up < 0 || most < 20 * dx * dx) break;
    path.push(up);
  }
  return path;
}
const line = (r, path) => [0, 5, 10, 20, 30, 45, 60].filter((k) => k < path.length).map((k) => `${r.z[path[k]].toFixed(1)}/${r.soil[path[k]].toFixed(1)}`).join(' ');
const coastal = (r) => { let s = 0, c = 0; for (let y = Math.floor(ny * 0.82); y < ny - 1; y++) for (let x = 0; x < nx; x++) { s += r.soil[y * nx + x]; c++; } return (s / c).toFixed(2); };
console.log(`下ごしらえ ${spin} 年 ${spun.toFixed(1)} 秒、最高 ${Math.max(...a.z).toFixed(0)} m`);
const path = trunk(b);
console.log('いちばん大きな川の筋を河口から上流へ（高さ/堆積物の厚さ、m）。河口から 0,5,10,20,30,45,60 マス');
console.log('年 海面 | 海面が動く: 川の筋 平野の堆積物平均 | 動かない: 川の筋 平野の堆積物平均 | 計算(秒)');
const s0 = performance.now();
for (let t = 0; t <= YRS; t += 5000) {
  if (t > 0) { a.run(5000, dt); b.run(5000, dt); }
  console.log(`${t} ${sea(t).toFixed(0)} | ${line(a, path)} ${coastal(a)} | ${line(b, path)} ${coastal(b)} | ${((performance.now() - s0) / 1000).toFixed(1)}`);
}
