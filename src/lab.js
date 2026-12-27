// lab.html の画面。計算はすべて Worker に任せる。

import { BENCHMARKS } from './benchmarks.js';
import { METERS_PER_CELL, PRESETS } from './terrain.js';

const $ = (id) => document.getElementById(id);
const worker = () => new Worker(new URL('./lab-worker.js', import.meta.url), { type: 'module' });
const river = worker(), checker = worker();
const state = { preset: 'soft', x: 128, y: 112, rate: 100, mode: 'speed' };
const MODES = { speed: { name: '流速', low: '0 m/s', high: '8 m/s以上' }, depth: { name: '水深', low: '0 m', high: '2 m以上' }, kind: { name: '流れの種類', low: '緩やかな流れ', high: '急流（波より速い）' } };
const DEEP = [28, 92, 140], PALE = [196, 246, 240]; // 小さい値から大きい値へ
let n = 0, ground = null, latest = null, clock = null;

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
const restart = () => { latest = clock = null; river.postMessage({ type: 'start', ...state }); };
const moveSource = () => river.postMessage({ type: 'source', x: state.x, y: state.y, rate: state.rate });
choose('presets', Object.entries(PRESETS).map(([id, p]) => [id, p.name]), 'preset', restart);
choose('rates', [5, 20, 100, 500].map((r) => [r, `${r} m³`]), 'rate', moveSource);
choose('modes', Object.entries(MODES).map(([id, m]) => [id, m.name]), 'mode', () => { legend(); draw(); });

function legend() {
  const m = MODES[state.mode], a = `rgb(${DEEP})`, b = `rgb(${PALE})`;
  $('scale').style.background = state.mode === 'kind' ? `linear-gradient(90deg, ${a} 50%, ${b} 50%)` : `linear-gradient(90deg, ${a}, ${b})`;
  $('low').textContent = m.low; $('high').textContent = m.high;
}

/** 真上から見た山の陰影 */
function shade(rock) {
  const out = new Uint8ClampedArray(n * n * 3);
  let top = 0;
  for (const v of rock) top = Math.max(top, v);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const gx = rock[y * n + Math.min(n - 1, x + 1)] - rock[y * n + Math.max(0, x - 1)];
      const gy = rock[Math.min(n - 1, y + 1) * n + x] - rock[Math.max(0, y - 1) * n + x];
      const light = (1 + 0.45 * (gx + gy)) / Math.hypot(1, 0.5 * gx, 0.5 * gy);
      const t = rock[i] / top, k = 0.35 + 0.45 * Math.max(0, light);
      out[i * 3] = (112 + 60 * t) * k; out[i * 3 + 1] = (110 + 42 * t) * k; out[i * 3 + 2] = (92 + 40 * t) * k;
    }
  }
  return out;
}

const small = document.createElement('canvas');
function draw() {
  if (!ground) return;
  const ctx = small.getContext('2d'), image = ctx.createImageData(n, n), p = image.data;
  for (let i = 0; i < n * n; i++) {
    let [r, g, b] = [ground[i * 3], ground[i * 3 + 1], ground[i * 3 + 2]];
    const d = latest?.depth[i] ?? 0;
    if (d > 0.005) {
      const v = latest.speed[i];
      const t = state.mode === 'speed' ? Math.min(1, v / 8) : state.mode === 'depth' ? Math.min(1, d / 2) : +(v * v > 9.81 * d);
      const cover = Math.min(1, 0.35 + d * 6);
      r += (DEEP[0] + (PALE[0] - DEEP[0]) * t - r) * cover;
      g += (DEEP[1] + (PALE[1] - DEEP[1]) * t - g) * cover;
      b += (DEEP[2] + (PALE[2] - DEEP[2]) * t - b) * cover;
    }
    p[i * 4] = r; p[i * 4 + 1] = g; p[i * 4 + 2] = b; p[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const map = $('map'), big = map.getContext('2d'), s = map.width / n;
  big.imageSmoothingEnabled = false;
  big.drawImage(small, 0, 0, map.width, map.height);
  big.beginPath();
  big.arc((state.x + 0.5) * s, (state.y + 0.5) * s, 13, 0, 7);
  big.lineWidth = 6; big.strokeStyle = '#0c2529'; big.stroke();
  big.lineWidth = 3; big.strokeStyle = '#fff'; big.stroke();
}

const duration = (s) => (s < 3600 ? `${Math.floor(s / 60)}分` : `${(s / 3600).toFixed(1)}時間`);
river.onmessage = ({ data }) => {
  if (data.type === 'terrain') {
    n = small.width = small.height = data.n;
    ground = shade(data.rock);
    draw();
    return;
  }
  latest = data;
  requestAnimationFrame(() => { draw(); river.postMessage({ type: 'drawn' }); });
  const now = performance.now();
  if (!clock) clock = { now, time: data.time };
  else if (now - clock.now > 1000) {
    $('pace').textContent = `現実の${Math.round((data.time - clock.time) / ((now - clock.now) / 1000))}倍`;
    clock = { now, time: data.time };
  }
  $('time').textContent = duration(data.time);
  $('typical').textContent = `${data.typical.toFixed(1)} m/s`;
  $('fastest').textContent = `${data.fastest.toFixed(1)} m/s`;
  $('rapid').textContent = `${Math.round(data.rapid * 100)}%`;
  $('leak').textContent = data.leak < 1e-9 ? 'ほぼ0' : data.leak.toExponential(0);
};
const cellAt = (e) => {
  const r = $('map').getBoundingClientRect(), f = (v) => Math.min(n - 4, Math.max(3, Math.floor(v * n)));
  return [f((e.clientX - r.left) / r.width), f((e.clientY - r.top) / r.height)];
};
$('map').onpointermove = (e) => {
  if (!latest) return;
  const [x, y] = cellAt(e), i = y * n + x, d = latest.depth[i], v = latest.speed[i];
  $('probe').textContent = d > 0.005 ? `ここは水深 ${d.toFixed(2)} m、流速 ${v.toFixed(1)} m/s。${v * v > 9.81 * d ? '急流です。' : '緩やかな流れです。'}` : 'ここに水はありません。';
};
$('map').onclick = (e) => { [state.x, state.y] = cellAt(e); moveSource(); draw(); };

// 答え合わせ
$('tests').innerHTML = Object.entries(BENCHMARKS).map(([id, b]) => `<article id="test-${id}"><h3>${b.name}</h3><p class="verdict">計算中</p><svg role="img" aria-label="${b.name}の、理論と計算の水面"></svg><p>${b.about}</p></article>`).join('');
const plots = {};
function plot(id) {
  const svg = $(`test-${id}`).querySelector('svg'), { x, bed, got, want } = plots[id];
  const w = svg.clientWidth, h = svg.clientHeight, left = 40, bottom = h - 22;
  const low = Math.min(...bed), high = Math.max(...got, ...want), wide = x.at(-1) + x[0];
  const X = (v) => left + (v / wide) * (w - left), Y = (v) => bottom - ((v - low) / (high - low)) * (bottom - 10);
  const path = (a) => a.map((v, i) => `${i ? 'L' : 'M'}${X(x[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  const every = Math.ceil(x.length / 50), digits = high - low < 1 ? 2 : 1;
  svg.innerHTML = `<path d="${path(bed)}L${w} ${bottom}L${left} ${bottom}Z" fill="var(--bed)"/>
    <line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    <path d="${path(want)}" fill="none" stroke="var(--ink)" stroke-width="2"/>
    ${got.map((v, i) => (i % every ? '' : `<circle cx="${X(x[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3" fill="var(--water)" stroke="var(--bg)" stroke-width="1"><title>${x[i].toFixed(1)} m：計算 ${v.toFixed(3)}、理論 ${want[i].toFixed(3)}</title></circle>`)).join('')}
    <text x="${left - 6}" y="14" text-anchor="end">${high.toFixed(digits)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(digits)}</text>
    <text x="${left}" y="${h - 4}">${BENCHMARKS[id].axis ?? '高さ（m）'}</text><text x="${w}" y="${h - 4}" text-anchor="end">距離 ${wide.toFixed(0)} m</text>`;
}
checker.onmessage = ({ data }) => {
  if (data.type === 'slopes') {
    $('slopes').innerHTML = data.rows.map((r) => `<tr><td>${+(r.slope * 100).toFixed(1)}%</td><td>${r.want.toFixed(2)} m/s</td><td>${r.got.toFixed(2)} m/s</td><td>${r.froude > 1 ? '急流' : '緩やか'}</td></tr>`).join('');
    return;
  }
  const b = BENCHMARKS[data.id], pass = data.error < b.limit;
  plots[data.id] = data.plot;
  $(`test-${data.id}`).querySelector('.verdict').textContent = `${pass ? '合格' : '不合格'}　${b.unit ? (pass ? '水は動かなかった' : `最大 ${data.error.toExponential(1)} ${b.unit}で動いた`) : `水深の誤差 ${(data.error * 100).toFixed(2)}%`}`;
  plot(data.id);
};
addEventListener('resize', () => Object.keys(plots).forEach(plot));

legend();
restart();
checker.postMessage({ type: 'check' });
