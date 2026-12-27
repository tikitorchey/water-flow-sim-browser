// slope-lab.html の画面。計算はすべて Worker に任せる。

import { Relief } from './relief.js';
import { PUBLISHED, SLOPE_BENCHMARKS } from './slope-benchmarks.js';
import { BANKS } from './slope-scenes.js';

const $ = (id) => document.getElementById(id);
const worker = () => new Worker(new URL('./slope-lab-worker.js', import.meta.url), { type: 'module' });
const field = worker(), checker = worker();

/** tools/slope-reality.mjs の結果。[場所, 実際の間隔, 計算の間隔（m）] */
const VALLEYS = [['Dragon’s Back', 30, 25], ['Point of the Mountain', 54, 50], ['Napa Valley', 128, 87], ['Gabilan Mesa', 163, 111], ['Eaton Hollow', 321, 299]];
/** [水量 m³/s, 粒径 mm, 実際の川の傾向, 計算の幅（m）] */
const WIDTHS = [[10, 30, 14.3, 8.6], [30, 50, 21.9, 13.1], [100, 30, 41.8, 29.3], [300, 50, 64.1, 44.9], [1000, 60, 109.1, 76.4], [3000, 100, 167.4, 117.2]];

const mix = (a, b, t) => { const k = Math.min(1, Math.max(0, t)); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; };
const GRASS = [126, 142, 88], EARTH = [176, 140, 98], LOOSE = [214, 160, 92], DAMP = [84, 96, 92], WATER = [58, 150, 186], ROCK = [150, 146, 138], HARD = [112, 104, 124], GRAVEL = [206, 192, 160], DANGER = [226, 88, 62], SAFE = [120, 172, 150], PALE = [236, 226, 196];
const css = (c) => `rgb(${c.map(Math.round)})`;
const number = (v, digits = 0) => v.toLocaleString('ja-JP', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const span = (hours) => (hours < 48 ? `${number(hours)}時間` : `${number(hours / 24, 1)}日`);

/** 場面ごとの、操作・色分け・読み取り値 */
const VIEWS = {
  cliff: {
    name: '崖と雨', lead: '高さ26 mの土の崖に雨を降らせます。地下水が上がるか、川が足元を削ると、どこかが崩れます。1マス1.5 mです。',
    controls: {
      cohesion: ['土の粘着力', [[15, '弱い（15 kPa）'], [30, 'ふつう（30 kPa）'], [60, '強い（60 kPa）']]],
      rain: ['雨', [[0, 'なし'], [10, '毎時10 mm'], [30, '毎時30 mm']]],
      river: ['崖の足元', [[false, 'そのまま'], [true, '川が削る']]],
    },
    modes: { land: '土', safety: '崩れやすさ' },
    start: { cohesion: 30, rain: 30, river: false, mode: 'land' },
    shape: { tall: 1, low: -2, middle: 14 }, angle: { turn: 0.75, tilt: 0.6, zoom: 1.12 },
    height: (d) => { const { extra } = d.layers; return extra.some((v) => v > 0) ? d.height.map((v, i) => v + extra[i]) : d.height; },
    color(d, i, mode) {
      const { extra, loose, safety, wet } = d.layers, x = (i % d.nx) + 0.5;
      if (mode === 'safety') return extra[i] > 0.05 ? LOOSE : safety[i] > 8 ? [150, 150, 142] : mix(DANGER, SAFE, (safety[i] - 1) / 0.8);
      if (extra[i] > 0.05) return LOOSE;
      if (d.bank !== null && x * d.dx > d.bank && d.height[i] < 9.2) return WATER;
      let c = d.height[i] > 33 && loose[i] < 0.05 ? GRASS : EARTH;
      if (loose[i] > 0.05) c = mix(c, LOOSE, loose[i] / 0.8);
      return wet[i] < 0.6 ? mix(DAMP, c, wet[i] / 0.6 + 0.45) : c;
    },
    legend: { land: [[EARTH, '元の土'], [LOOSE, '崩れた土'], [DAMP, '地下水がわき出る所']], safety: [[DANGER, '安全率1（崩れる寸前）'], [SAFE, '1.8以上'], [[150, 150, 142], 'すべり面が見つからない所']] },
    facts: (f) => [['経過時間', span(f.hours)], ['降った雨の合計', `${number(f.rained)} mm`], ['いちばん小さい安全率', f.moving ? '崩れている' : f.lowest > 8 ? '–' : number(f.lowest, 2)], ['崩れた回数', `${number(f.count)}回`], ['崩れた土の合計', `${number(f.volume)} m³`], ['地下水のいちばん高い所', `川から${number(f.water, 1)} m`]],
    probe: (d, i) => `地面の高さ ${number(d.height[i], 1)} m。地下水面はその${number(Math.max(0, d.layers.wet[i]), 1)} m下。崩れた土の厚さ ${number(d.layers.loose[i], 1)} m。${d.layers.safety[i] < 8 ? `ここを通るすべり面の安全率は、小さいもので${number(d.layers.safety[i], 2)}。` : ''}`,
    chart: ['最後に崩れた所の断面', cliffSection],
  },
  bank: {
    name: '川岸', lead: '砂利の平野にまっすぐ近い溝を掘り、洪水を流し続けます。岸の強さや勾配で、川の姿が変わります。長さ512 mの区間で、下流端は上流端につながっています。',
    controls: {
      bank: ['岸', Object.entries(BANKS).map(([id, b]) => [id, b.name])],
      slope: ['川の勾配', [[0.004, '0.4%'], [0.006, '0.6%'], [0.008, '0.8%']]],
      spiral: ['曲がりで生じる、底の内向きの流れ', [[true, 'あり'], [false, 'なし']]],
    },
    modes: { water: '水と砂利', change: '掘れた・積もった' },
    start: { bank: 'bare', slope: 0.006, spiral: true, flow: 100, mode: 'water' },
    shape: { tall: 6, low: -5, middle: 1 }, angle: { turn: 0.35, tilt: 0.95, zoom: 0.9 },
    height: (d) => d.height.map((v, i) => v + d.layers.depth[i]),
    color(d, i, mode) {
      const { depth, firm, change } = d.layers;
      if (mode === 'change') return change[i] < 0 ? mix([170, 164, 150], [44, 110, 170], -change[i] / 2) : mix([170, 164, 150], [232, 150, 60], change[i] / 1);
      const c = mix(GRAVEL, GRASS, firm[i]);
      return mix(c, [28, 98, 150], depth[i] > 0.12 ? 0.25 + depth[i] / 1.6 : depth[i] * 2);
    },
    legend: { water: [[[28, 98, 150], '深い水'], [mix(GRAVEL, [28, 98, 150], 0.3), '浅い水'], [GRAVEL, '砂利'], [GRASS, '元の岸']], change: [[[44, 110, 170], '2 m以上掘れた'], [[232, 150, 60], '1 m以上積もった']] },
    facts: (f) => [['洪水が続いた日数', `${number(f.days, 1)}日`], ['川原の幅', `${number(f.width)} m`], ['流れの筋の数（平均）', `${number(f.streams, 1)}本`], ['いちばん深い所', `${number(f.deepest, 1)} m`], ['岸から崩れ落ちた砂利', `${number(f.toppled)} m³`], ['地形変化の早回し', `${f.haste}倍`]],
    probe: (d, i) => (d.layers.depth[i] > 0 ? `水深 ${number(d.layers.depth[i], 2)} m。川底を引きずる力は、砂利が動き出す限界の${number(d.layers.pull[i], 1)}倍。` : '水の上に出ています。') + `最初より${number(Math.abs(d.layers.change[i]), 2)} m${d.layers.change[i] < 0 ? '低い' : '高い'}。`,
    chart: ['川を横に切った断面（触れた位置）', bankSection],
  },
  mountain: {
    name: '雨と山', lead: '平らな土地が隆起し、雨が刻んでいきます。約3.8 km四方で、1回の計算が1,000年です。谷も尾根も、わずかな凹凸から自然に決まります。',
    controls: {
      runoff: ['地面を流れる雨（1年あたり）', [[0.5, '0.5 m'], [1, '1 m'], [3, '3 m']]],
      uplift: ['隆起の速さ（1年あたり）', [[2e-4, '0.2 mm'], [5e-4, '0.5 mm'], [1e-3, '1 mm']]],
      layered: ['岩', [[false, '一様'], [true, '硬い層が傾いて重なる']]],
    },
    modes: { land: '土と岩', water: '水の集まり' },
    start: { runoff: 1, uplift: 5e-4, layered: false, mode: 'land' },
    shape: { tall: 1.4, low: -150, middle: 120 }, angle: { turn: 0.6, tilt: 0.65, zoom: 1.08 },
    height: (d) => d.height,
    color(d, i, mode) {
      const { area, soil, hard, lake } = d.layers, stream = Math.min(1, Math.max(0, (Math.log10(area[i]) - 4.7) / 1.2));
      if (lake[i] > 0.5) return WATER;
      if (mode === 'water') return mix([92, 98, 100], [150, 236, 240], (Math.log10(area[i]) - 2.9) / 3.4);
      const bare = hard[i] > 1 ? HARD : ROCK;
      return mix(mix(bare, GRASS, soil[i] / 0.35), WATER, stream > 0 ? 0.35 + 0.65 * stream : 0);
    },
    legend: { land: [[GRASS, '土に覆われた斜面'], [ROCK, 'むき出しの岩'], [HARD, '硬い岩'], [WATER, '川']], water: [[[92, 98, 100], '水が集まらない所'], [[150, 236, 240], '広い範囲の水が集まる所']] },
    facts: (f) => [['経過年数', f.years < 1e4 ? `${number(f.years)}年` : `${number(f.years / 1e4)}万年`], ['いちばん高い所', `${number(f.highest)} m`], ['平均の高さ', `${number(f.mean)} m`], ['岩がむき出しの割合', `${number(f.bare * 100)}%`], ['川の凹み具合 θ', Number.isFinite(f.theta) ? number(f.theta, 2) : '–'], ['隆起のうち削られた割合', f.lifted > 0 ? `${number((f.gone / f.lifted) * 100)}%` : '–']],
    probe: (d, i) => `高さ ${number(d.height[i])} m。上流の広さ ${number(d.layers.area[i] / 1e6, 2)} km²。勾配 ${number(d.layers.slope[i] * 100)}%。土の厚さ ${number(d.layers.soil[i], 2)} m。`,
    chart: ['川の勾配と、上流の広さの関係', riverChart],
  },
};

const settings = Object.fromEntries(Object.entries(VIEWS).map(([id, v]) => [id, { ...v.start }]));
let scene = 'cliff', latest = null, round = 0, playing = true, spot = 64;
const relief = new Relief($('land'), (x, y) => {
  if (!latest) return;
  spot = x;
  $('probe').textContent = VIEWS[scene].probe(latest, y * latest.nx + x);
  if (scene === 'bank') chart();
});
if (!relief.gl) $('probe').textContent = 'この端末では立体を表示できません（WebGL2 が必要です）。数値とグラフは動きます。';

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
function play(on) {
  playing = on;
  $('play').textContent = on ? '止める' : '動かす';
  field.postMessage({ type: 'play', playing: on });
}
function start() {
  latest = null; round++;
  $('chart').replaceChildren();
  $('chartNote').textContent = '';
  field.postMessage({ type: 'start', scene, round, ...settings[scene] });
  play(true);
}
function open(id) {
  scene = id;
  const v = VIEWS[id], own = settings[id];
  relief.angle = { ...v.angle };
  $('lead').textContent = v.lead;
  $('chartName').textContent = v.chart[0];
  $('probe').textContent = '地形に触れると、その場所の値が出ます。横になぞると回ります。';
  $('controls').replaceChildren(...Object.entries(v.controls).map(([key, [title, options]]) => group(title, options, own[key], (value) => { own[key] = value; start(); })),
    group('色分け', Object.entries(v.modes), own.mode, (value) => { own.mode = value; legend(); paint(); }));
  legend(); start();
}
function legend() {
  $('legend').innerHTML = VIEWS[scene].legend[settings[scene].mode].map(([c, text]) => `<span><i class="swatch" style="background:${css(c)}"></i>${text}</span>`).join('');
}
function paint() {
  if (!latest) return;
  const v = VIEWS[scene], mode = settings[scene].mode;
  relief.show({ ...latest, height: v.height(latest) }, (i) => v.color(latest, i, mode), v.shape);
}
function chart() { if (latest) VIEWS[scene].chart[1](latest); }

field.onmessage = ({ data }) => {
  if (data.round !== round) return;
  latest = data;
  requestAnimationFrame(() => {
    if (data.round !== round) return;
    paint(); chart();
    $('facts').innerHTML = VIEWS[scene].facts(data.facts).map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
    field.postMessage({ type: 'drawn' });
  });
};
choose($('scenes'), Object.entries(VIEWS).map(([id, v]) => [id, v.name]), scene, open);
$('play').onclick = () => play(!playing);
$('again').onclick = start;
$('near').onclick = () => relief.zoom(0.85);
$('far').onclick = () => relief.zoom(1 / 0.85);

// ---- グラフ ----

/** 横に距離、縦に高さをとった断面の枠 */
function frame(low, high, wide, note) {
  const svg = $('chart'), w = svg.clientWidth, h = svg.clientHeight, left = 40, bottom = h - 22;
  const X = (v) => left + (v / wide) * (w - left), Y = (v) => bottom - ((v - low) / (high - low)) * (bottom - 10);
  const line = (points) => points.map(([x, y], k) => `${k ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join('');
  const under = (points) => `${line(points)}L${X(points.at(-1)[0]).toFixed(1)} ${bottom}L${X(points[0][0]).toFixed(1)} ${bottom}Z`;
  const labels = `<text x="${left - 6}" y="16" text-anchor="end">${high.toFixed(0)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(0)}</text><text x="${left}" y="${h - 4}">高さ（m）</text><text x="${w}" y="${h - 4}" text-anchor="end">${note}</text>`;
  return { svg, line, under, labels };
}

function cliffSection({ cut, dx, nx }) {
  if (!cut) { $('chart').replaceChildren(); $('chartNote').textContent = 'まだ崩れていません。'; return; }
  const at = (a) => a.map((v, x) => [(x + 0.5) * dx, v]), f = frame(0, 40, nx * dx, `距離 ${(nx * dx).toFixed(0)} m`);
  const slip = at(cut.slip).filter(([, v]) => v !== null), body = slip.map(([x]) => [x, cut.ground[Math.floor(x / dx)]]);
  f.svg.innerHTML = `<path d="${f.under(at(cut.ground))}" fill="${css(EARTH)}"/>
    ${slip.length > 1 ? `<path d="${f.line(body)}${f.line([...slip].reverse()).replace('M', 'L')}Z" fill="${css(DANGER)}" opacity=".75"/>` : ''}
    <path d="${f.under(at(cut.rock))}" fill="${css([90, 86, 82])}"/>
    <path d="${f.line(at(cut.table))}" fill="none" stroke="${css([40, 120, 170])}" stroke-width="2.5"/>${f.labels}`;
  $('chartNote').textContent = '赤が崩れた塊、青い線がそのときの地下水面です。縦横は同じ縮尺ではありません。';
}

function bankSection({ height, layers, nx, ny, dx }) {
  const bed = [], top = [];
  for (let y = 0; y < ny; y++) { const i = y * nx + Math.min(nx - 1, spot), x = (y + 0.5) * dx; bed.push([x, height[i]]); top.push([x, height[i] + layers.depth[i]]); }
  const f = frame(Math.floor(Math.min(-1, ...bed.map((p) => p[1]))), 3, ny * dx, `川を横切る距離 ${ny * dx} m`);
  f.svg.innerHTML = `<path d="${f.under(top)}" fill="${css(WATER)}"/><path d="${f.under(bed)}" fill="${css(GRAVEL)}"/>${f.labels}`;
  $('chartNote').textContent = '高さは大きく引き伸ばしています。';
}

function riverChart({ points, theta }) {
  const svg = $('chart'), w = svg.clientWidth, h = svg.clientHeight, left = 46, bottom = h - 22;
  const X = (v) => left + ((v - 5.6) / 1.4) * (w - left - 8), Y = (v) => bottom - ((v + 3) / 3) * (bottom - 10);
  if (points.length < 2) { svg.replaceChildren(); $('chartNote').textContent = '川がまだ育っていません。'; return; }
  const mx = points.reduce((a, p) => a + p[0], 0) / points.length, my = points.reduce((a, p) => a + p[1], 0) / points.length;
  svg.innerHTML = `<path d="M${X(5.7)} ${Y(my - theta * (5.7 - mx))}L${X(6.9)} ${Y(my - theta * (6.9 - mx))}" stroke="var(--ink)" stroke-width="2"/>
    ${points.map((p) => `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="4" fill="var(--water)"><title>${(10 ** p[0] / 1e6).toFixed(2)} km²：勾配 ${(100 * 10 ** p[1]).toFixed(1)}%</title></circle>`).join('')}
    ${[0, -1, -2, -3].map((v) => `<line x1="${left}" x2="${w}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" opacity=".5"/><text x="${left - 6}" y="${Y(v) + 5}" text-anchor="end">${100 * 10 ** v}%</text>`).join('')}
    <text x="${left}" y="${h - 4}">上流の広さ 0.5 km²</text><text x="${w}" y="${h - 4}" text-anchor="end">10 km²</text>`;
  $('chartNote').textContent = `直線の傾きが θ です（今は ${theta.toFixed(2)}）。隆起と侵食がつり合った実際の川では、0.4〜0.6がよく報告されています（Lague, 2014）。`;
}

// ---- 答え合わせ ----

$('valleys').innerHTML = VALLEYS.map(([name, a, b]) => `<tr><td>${name}</td><td>${a} m</td><td>${b} m</td><td>${(b / a).toFixed(2)}倍</td></tr>`).join('');
$('widths').innerHTML = WIDTHS.map(([q, d, a, b]) => `<tr><td>${number(q)} m³/秒</td><td>${d} mm</td><td>${a.toFixed(0)} m</td><td>${b.toFixed(0)} m</td><td>${(b / a).toFixed(2)}倍</td></tr>`).join('');
const published = (got) => { $('published').innerHTML = PUBLISHED.map((p, k) => `<tr><td>高さ${p.height} m、粘着力${p.earth.cohesion} kPa、摩擦角${p.earth.friction}°</td><td>${p.want.toFixed(2)}</td><td>${got ? got[k].toFixed(2) : '計算中'}</td></tr>`).join(''); };
published(null);
$('tests').innerHTML = Object.entries(SLOPE_BENCHMARKS).map(([id, b]) => `<article id="test-${id}"><h3>${b.name}</h3><p class="verdict">計算中</p><svg role="img" aria-label="${b.name}の、理論と計算の比較"></svg><p>${b.about}</p></article>`).join('');
const plots = {};
function plot(id) {
  const svg = $(`test-${id}`).querySelector('svg'), { x, got, want, from = 0, to = x.at(-1) + x[0] } = plots[id], { axis, unit = '距離', wide = 'm' } = SLOPE_BENCHMARKS[id];
  const w = svg.clientWidth, h = svg.clientHeight, left = 40, bottom = h - 22, high = Math.max(...got, ...want);
  const X = (v) => left + ((v - from) / (to - from)) * (w - left), Y = (v) => bottom - (v / high) * (bottom - 10), every = Math.ceil(x.length / 40);
  svg.innerHTML = `<line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    <path d="${want.map((v, i) => `${i ? 'L' : 'M'}${X(x[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="var(--ink)" stroke-width="2"/>
    ${got.map((v, i) => (i % every ? '' : `<circle cx="${X(x[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3" fill="var(--water)" stroke="var(--bg)" stroke-width="1"><title>${x[i].toFixed(0)} ${wide}：計算 ${v.toFixed(2)}、理論 ${want[i].toFixed(2)}</title></circle>`)).join('')}
    <text x="${left - 6}" y="14" text-anchor="end">${high.toFixed(1)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">0</text>
    <text x="${left}" y="${h - 4}">${axis}</text><text x="${w}" y="${h - 4}" text-anchor="end">${unit} ${to.toFixed(0)} ${wide}</text>`;
}
checker.onmessage = ({ data }) => {
  if (data.type === 'published') { published(data.got); return; }
  plots[data.id] = data.plot;
  $(`test-${data.id}`).querySelector('.verdict').textContent = `${data.error < SLOPE_BENCHMARKS[data.id].limit ? '合格' : '不合格'}　誤差 ${(data.error * 100).toFixed(1)}%`;
  plot(data.id);
};
addEventListener('resize', () => { Object.keys(plots).forEach(plot); chart(); });

open(scene);
checker.postMessage({ type: 'check' });
