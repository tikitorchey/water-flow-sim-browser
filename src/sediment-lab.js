// sediment-lab.html の画面。計算はすべて Worker に任せる。

import { SEDIMENT_BENCHMARKS } from './sediment-benchmarks.js';
import { GRAINS, SCENES } from './sediment-scenes.js';

const $ = (id) => document.getElementById(id);
const worker = () => new Worker(new URL('./sediment-lab-worker.js', import.meta.url), { type: 'module' });
const river = worker(), checker = worker();
const MIXES = { all: ['3種類', [0.3, 0.4, 0.3]], gravel: ['砂利だけ', [1, 0, 0]], sand: ['砂だけ', [0, 1, 0]], mud: ['泥だけ', [0, 0, 1]] };
const COLORS = [[224, 123, 57], [239, 210, 122], [154, 134, 216]]; // 砂利・砂・泥
const THIN = [70, 62, 48], THICK = [250, 226, 160], WATER = [70, 165, 190];
/**
 * 水槽実験の勾配との比較（tools/fan-experiment.mjs の結果）。
 * [粒径 µm, 水量 cm³/s, 実験, 直す前の計算, 今の計算, 川筋の幅を実験に合わせた理論]
 */
const FANS = [
  [160, 475, 0.052, 0.055, 0.038, 0.047],
  [160, 230, 0.082, 0.108, 0.061, 0.079],
  [160, 120, 0.124, 0.194, 0.084, 0.119],
  [270, 465, 0.055, 0.064, 0.044, 0.051],
  [270, 230, 0.087, 0.118, 0.07, 0.082],
  [270, 120, 0.13, 0.206, 0.096, 0.123],
  [460, 465, 0.058, 0.074, 0.054, 0.054],
  [460, 230, 0.086, 0.131, 0.086, 0.087],
  [460, 120, 0.125, 0.219, 0.117, 0.13],
  [550, 230, 0.1, 0.138, 0.094, 0.09],
];
const state = { scene: 'fan', mix: 'all', supply: 2, haste: 40, mode: 'grain', playing: true };
let latest = null;

function choose(box, options, key, change) {
  $(box).append(...options.map(([value, label]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('aria-pressed', state[key] === value);
    b.onclick = () => {
      state[key] = value;
      for (const other of $(box).children) other.setAttribute('aria-pressed', other === b);
      change();
    };
    return b;
  }));
}
function play(on) {
  state.playing = on;
  $('play').textContent = on ? '止める' : '動かす';
  river.postMessage({ type: 'play', playing: on });
}
const start = () => {
  river.postMessage({ type: 'start', scene: state.scene, flow: 200, supply: state.supply, mix: MIXES[state.mix][1], haste: state.haste });
  play(true);
};
choose('scenes', Object.entries(SCENES).map(([id, s]) => [id, s.name]), 'scene', start);
choose('mixes', Object.entries(MIXES).map(([id, m]) => [id, m[0]]), 'mix', start);
choose('supplies', [0.5, 2, 4].map((v) => [v, `${v} m³`]), 'supply', start);
choose('hastes', [5, 20, 40].map((v) => [v, `${v}倍`]), 'haste', start);
choose('modes', [['grain', '粒の種類'], ['thick', '積もった厚さ']], 'mode', () => { legend(); draw(); });
$('play').onclick = () => play(!state.playing);
$('again').onclick = start;

function legend() {
  const item = (color, text) => `<span><i class="swatch" style="background:rgb(${color})"></i>${text}</span>`;
  $('legend').innerHTML = (state.mode === 'grain' ? GRAINS.map((g, k) => item(COLORS[k], `${g.name}（${g.label}）`)).join('')
    : item(THIN, '0 m') + item(THICK, '10 m以上')) + item(WATER, '水');
}

const small = document.createElement('canvas');
function draw() {
  if (!latest) return;
  const { n, depth, thick, ground, mix } = latest;
  small.width = small.height = n;
  const ctx = small.getContext('2d'), image = ctx.createImageData(n, n), p = image.data;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const gx = ground[y * n + Math.min(n - 1, x + 1)] - ground[y * n + Math.max(0, x - 1)];
      const gy = ground[Math.min(n - 1, y + 1) * n + x] - ground[Math.max(0, y - 1) * n + x];
      const light = 0.82 + 0.3 * Math.max(-1, Math.min(1, (gx + gy) * 0.35));
      let c = [104, 98, 88];
      const cover = Math.min(1, thick[i] / 0.3);
      if (cover > 0.05) {
        const t = Math.min(1, thick[i] / 10);
        const own = [0, 1, 2].map((q) => (state.mode === 'grain' ? COLORS.reduce((a, col, k) => a + col[q] * mix[i * 3 + k], 0) : THIN[q] + (THICK[q] - THIN[q]) * t));
        c = c.map((v, q) => v + (own[q] - v) * cover);
      }
      const wet = depth[i] > 0.05 ? Math.min(0.75, 0.08 + depth[i] * 0.14) : 0;
      for (let q = 0; q < 3; q++) p[i * 4 + q] = c[q] * light * (1 - wet) + WATER[q] * wet;
      p[i * 4 + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const map = $('map'), big = map.getContext('2d');
  big.imageSmoothingEnabled = false;
  big.drawImage(small, 0, 0, map.width, map.height);
  section();
}

/** 中央の線に沿った断面 */
function section() {
  const { n, depth, thick, ground } = latest, svg = $('section'), w = svg.clientWidth, h = svg.clientHeight, x = n >> 1;
  const bed = [], rock = [], top = [];
  for (let y = 0; y < n; y++) { const i = y * n + x; bed.push(ground[i]); rock.push(ground[i] - thick[i]); top.push(ground[i] + (depth[i] > 0.02 ? depth[i] : 0)); }
  const low = Math.min(...rock) - 1, high = Math.max(...top) + 1, left = 40, bottom = h - 22;
  const X = (k) => left + (k / (n - 1)) * (w - left), Y = (v) => bottom - ((v - low) / (high - low)) * (bottom - 8);
  const line = (a) => a.map((v, k) => `${X(k).toFixed(1)} ${Y(v).toFixed(1)}`).join('L');
  const under = (a) => `M${line(a)}L${w} ${bottom}L${left} ${bottom}Z`;
  svg.innerHTML = `<path d="${under(top)}" fill="rgb(${WATER})"/><path d="${under(bed)}" fill="rgb(${COLORS[1]})"/><path d="${under(rock)}" fill="var(--bed)"/>
    <text x="${left - 6}" y="16" text-anchor="end">${high.toFixed(0)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(0)}</text>
    <text x="${left}" y="${h - 4}">高さ（m）　上流</text><text x="${w}" y="${h - 4}" text-anchor="end">下流 ${(n * 16 / 1000).toFixed(1)} km</text>`;
}

river.onmessage = ({ data }) => {
  latest = data;
  requestAnimationFrame(() => { draw(); river.postMessage({ type: 'drawn' }); });
  const hours = data.age / 3600;
  $('age').textContent = hours < 48 ? `${hours.toFixed(1)}時間` : `${(hours / 24).toFixed(1)}日`;
  let most = 0;
  for (const v of data.thick) if (v > most) most = v;
  $('thick').textContent = `${most.toFixed(1)} m`;
  $('ledger').innerHTML = data.ledger.map((l, k) => {
    if (!l.fed) return '';
    const part = (v) => `${((v / l.fed) * 100).toFixed(1)}%`, off = Math.abs((l.bed + l.water + l.out) / l.fed - 1);
    return `<tr><td><i class="swatch" style="background:rgb(${COLORS[k]})"></i>${GRAINS[k].name}</td><td>${(l.fed / 1e4).toFixed(1)}</td><td>${part(l.bed)}</td><td>${part(l.water)}</td><td>${part(l.out)}</td><td>${off < 1e-9 ? 'ほぼ0' : part(off * l.fed)}</td></tr>`;
  }).join('');
};
$('map').onpointermove = $('map').onpointerdown = (e) => {
  if (!latest) return;
  const { n, depth, thick, mix } = latest, r = $('map').getBoundingClientRect();
  const x = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))), y = Math.min(n - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * n)));
  const i = y * n + x, parts = GRAINS.map((g, k) => `${g.name}${Math.round(mix[i * 3 + k] * 100)}%`).join('、');
  $('probe').textContent = `${thick[i] < 0.01 ? '土砂は積もっていません。' : `厚さ ${thick[i].toFixed(2)} m。表面は${parts}。`}${depth[i] > 0.02 ? `水深 ${depth[i].toFixed(2)} m。` : ''}`;
};

// 答え合わせ
$('fans').innerHTML = FANS.map(([d, q, real, ...calc]) => `<tr><td>${(d / 1000).toFixed(2)} mm</td><td>${q}</td><td>${real.toFixed(3)}</td>${calc.map((v) => `<td>${v.toFixed(3)}<br><small>${(v / real).toFixed(2)}倍</small></td>`).join('')}</tr>`).join('');
$('tests').innerHTML = Object.entries(SEDIMENT_BENCHMARKS).map(([id, b]) => `<article id="test-${id}"><h3>${b.name}</h3><p class="verdict">計算中</p><svg role="img" aria-label="${b.name}の、理論と計算の比較"></svg><p>${b.about}</p></article>`).join('');
const plots = {};
function plot(id) {
  const svg = $(`test-${id}`).querySelector('svg'), { x, bed, got, want } = plots[id];
  const w = svg.clientWidth, h = svg.clientHeight, left = 40, bottom = h - 22;
  const low = Math.min(0, ...got, ...want), high = Math.max(...got, ...want), wide = x.at(-1) + x[0];
  const X = (v) => left + (v / wide) * (w - left), Y = (v) => bottom - ((v - low) / (high - low)) * (bottom - 10);
  const path = (a) => a.map((v, i) => `${i ? 'L' : 'M'}${X(x[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  const every = Math.ceil(x.length / 50);
  svg.innerHTML = `${bed ? `<path d="${path(bed)}L${w} ${bottom}L${left} ${bottom}Z" fill="var(--bed)"/>` : ''}
    <line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    <path d="${path(want)}" fill="none" stroke="var(--ink)" stroke-width="2"/>
    ${got.map((v, i) => (i % every ? '' : `<circle cx="${X(x[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3" fill="var(--water)" stroke="var(--bg)" stroke-width="1"><title>${x[i].toFixed(0)} m：計算 ${v.toFixed(3)}、理論 ${want[i].toFixed(3)}</title></circle>`)).join('')}
    <text x="${left - 6}" y="14" text-anchor="end">${high.toFixed(1)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(1)}</text>
    <text x="${left}" y="${h - 4}">${SEDIMENT_BENCHMARKS[id].axis}</text><text x="${w}" y="${h - 4}" text-anchor="end">距離 ${wide.toFixed(0)} m</text>`;
}
const DETAIL = {
  slope: (r) => `勾配の誤差 ${(r.error * 100).toFixed(1)}%`,
  delta: (r) => `先端の位置の誤差 ${(r.error * 100).toFixed(1)}%`,
};
checker.onmessage = ({ data }) => {
  const b = SEDIMENT_BENCHMARKS[data.id];
  plots[data.id] = data.plot;
  $(`test-${data.id}`).querySelector('.verdict').textContent = `${data.error < b.limit ? '合格' : '不合格'}　${DETAIL[data.id]?.(data) ?? `誤差 ${(data.error * 100).toFixed(1)}%`}`;
  plot(data.id);
};
addEventListener('resize', () => { Object.keys(plots).forEach(plot); if (latest) section(); });

legend();
start();
checker.postMessage({ type: 'check' });
