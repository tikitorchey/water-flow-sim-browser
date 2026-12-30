// range-lab.html の画面。計算はすべて Worker に任せる。

import { Relief } from './relief.js';

const $ = (id) => document.getElementById(id);
const field = new Worker(new URL('./range-lab-worker.js', import.meta.url), { type: 'module' });

const mix = (a, b, t) => { const k = Math.min(1, Math.max(0, t)); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; };
const GRASS = [126, 142, 88], LOW = [178, 170, 120], ROCK = [150, 146, 138], HARD = [112, 104, 124], WATER = [58, 150, 186], SEA = [40, 96, 150], FILL = [214, 176, 112];
const css = (c) => `rgb(${c.map(Math.round)})`;
const number = (v, digits = 0) => v.toLocaleString('ja-JP', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const years = (y) => (y < 1e4 ? `${number(y)}年` : `${number(y / 1e4, 1)}万年`);

const MODES = {
  land: { name: '土と岩', legend: [[GRASS, '土に覆われた山'], [FILL, '川が積もらせた砂礫（厚さ2 m以上）'], [ROCK, '泥岩'], [HARD, '砂岩'], [WATER, '川と湖'], [SEA, '海']] },
  fill: { name: '堆積物の厚さ', legend: [[[120, 120, 120], '0 m'], [mix([120, 120, 120], FILL, 0.5), '5 m'], [FILL, '10 m以上']] },
  rock: { name: '地表の岩', legend: [[ROCK, '泥岩（軟らかい）'], [HARD, '砂岩（硬い）']] },
};
const settings = { uplift: 2e-3, pace: 'slow', sea: 'still', mode: 'land' };
let latest = null, round = 0, playing = true;

const relief = new Relief($('land'), (x, y) => {
  if (!latest) return;
  const i = y * latest.nx + x, L = latest.layers;
  $('probe').textContent = `高さ ${number(latest.height[i], 1)} m。上流の広さ ${number(L.area[i] / 1e6, 2)} km²。堆積物の厚さ ${number(L.soil[i], 1)} m。運んでいる土砂 ${number(L.flux[i])} m³/年。${L.hard[i] > 1 ? '砂岩' : '泥岩'}。`;
});
if (!relief.gl) $('probe').textContent = 'この端末では立体を表示できません（WebGL2 が必要です）。数値は動きます。';
relief.angle = { turn: 0.5, tilt: 0.62, zoom: 1.05 };

function color(d, i, mode) {
  const { soil, area, hard, water } = d.layers;
  if (i >= d.nx * (d.ny - 1)) return SEA;
  if (mode === 'fill') return mix([120, 120, 120], FILL, soil[i] / 10);
  const bare = hard[i] > 1 ? HARD : ROCK;
  if (mode === 'rock') return bare;
  if (water[i] > 0) return WATER;
  const stream = Math.min(1, Math.max(0, (Math.log10(area[i]) - 6.3) / 1.2));
  let c = soil[i] > 2 ? FILL : mix(bare, d.height[i] < 40 ? LOW : GRASS, soil[i] / 0.4);
  return mix(c, WATER, stream > 0 ? 0.3 + 0.6 * stream : 0);
}

function choose(box, options, value, change) {
  box.replaceChildren(...options.map(([own, label]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('aria-pressed', own === value);
    b.onclick = () => { for (const other of box.children) other.setAttribute('aria-pressed', other === b); change(own); };
    return b;
  }));
}
function group(title, options, value, change) {
  const box = document.createElement('div'), head = document.createElement('h3'), seg = document.createElement('div');
  head.textContent = title; seg.className = 'seg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', title);
  choose(seg, options, value, change);
  box.append(head, seg);
  return box;
}
function play(on) { playing = on; $('play').textContent = on ? '止める' : '動かす'; field.postMessage({ type: 'play', playing: on }); }
function start() { latest = null; round++; field.postMessage({ type: 'start', round, uplift: settings.uplift }); field.postMessage({ type: 'pace', pace: settings.pace }); play(true); }
function legend() { $('legend').innerHTML = MODES[settings.mode].legend.map(([c, t]) => `<span><i class="swatch" style="background:${css(c)}"></i>${t}</span>`).join(''); }
function paint() { if (latest) relief.show(latest, (i) => color(latest, i, settings.mode), { tall: 3, low: -120, middle: 150 }); }

$('controls').replaceChildren(
  group('隆起の速さ（山の背、1年あたり）', [[1e-3, '1 mm'], [2e-3, '2 mm'], [4e-3, '4 mm']], settings.uplift, (v) => { settings.uplift = v; start(); }),
  group('1回の計算で進める年数', [['slow', '100年'], ['fast', '500年']], settings.pace, (v) => { settings.pace = v; field.postMessage({ type: 'pace', pace: v }); }),
  group('海面（押した時から）', [['still', '動かない'], ['cycle', '2万年で80 m下がり、1万年で戻る'], ['low', '2万年で80 m下がったまま']], settings.sea, (v) => { settings.sea = v; field.postMessage({ type: 'sea', sea: v }); }),
  group('色分け', Object.entries(MODES).map(([k, m]) => [k, m.name]), settings.mode, (v) => { settings.mode = v; legend(); paint(); }),
);
legend();

field.onmessage = ({ data }) => {
  if (data.round !== round) return;
  latest = data;
  requestAnimationFrame(() => {
    if (data.round !== round) return;
    paint();
    const f = data.facts;
    $('facts').innerHTML = [['経過年数', years(f.years)], ['いちばん高い所', `${number(f.high)} m`], ['平均の高さ', `${number(f.mean)} m`], ['海面', `${number(f.sea, 1)} m`], ['砂礫が2 m以上積もった所', `${number(f.thick * 100)}%`], ['隆起のうち海へ出た割合', f.lifted > 0 ? `${number((f.gone / f.lifted) * 100)}%` : '–']]
      .map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
    field.postMessage({ type: 'drawn' });
  });
};
$('play').onclick = () => play(!playing);
$('again').onclick = start;
$('near').onclick = () => relief.zoom(0.85);
$('far').onclick = () => relief.zoom(1 / 0.85);
start();
