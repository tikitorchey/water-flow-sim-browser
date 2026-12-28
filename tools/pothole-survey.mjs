// 渦の速さ・石・始まりの大きさを変えて甌穴を掘り、直径と深さの関係を見る。野外の実測と比べるため。
//   node tools/pothole-survey.mjs 渦の速さ 石の直径 石の数 始まりの半径（渦の芯の半径） [マスの大きさ] [何秒間計算するか] [1なら渦が穴と一緒に広がる]
import { createPothole } from '../src/detail-scenes.js';

const [spin, size, stones, start, dx = start / 5, seconds = 50, grows = 0] = process.argv.slice(2).map(Number);
const g = createPothole({ spin, size, stones, strength: 7e6, seed: Number(process.env.SEED ?? 1), dx, radius: start * 5, depth: start * 10, start, pace: Number(process.env.PACE ?? start / 100), grows: !!grows });
const t0 = Date.now(), track = [];
let next = 0;
while (Date.now() - t0 < seconds * 1000 && !g.finished()) {
  g.step();
  if (g.time > next) { next += 5; const s = g.shape(); track.push([g.age / 3.15e7, s.mouth * 200, s.wide * 200, s.depth * 100]); }
}
const pick = [0, 0.25, 0.5, 0.75, 1].map((f) => track[Math.round(f * (track.length - 1))]);
console.log(`${g.finished() ? '終' : '途中'} 渦${spin} 石${size * 100}cm×${stones} 始${start * 200}cm 粒${g.count} 出${g.left} 計算${g.time.toFixed(0)}s 早${g.haste.toExponential(0)}｜` + pick.map(([y, m, w, h]) => `${y.toFixed(2)}年 口${m.toFixed(0)} 幅${w.toFixed(0)} 深${h.toFixed(0)}`).join(' → '));
if (process.env.DRAW) for (let k = g.nz - 1; k > 0; k -= 2) console.log(Array.from({ length: g.nr }, (_, i) => { const c = k * g.nr + i; return g.bed[c] ? 'o' : g.rock[c] > 0.95 ? '#' : g.rock[c] > 0.5 ? '+' : g.rock[c] > 0.05 ? '-' : '.'; }).join(''));
