// rock-lab.html の画面。計算はすべて Worker に任せる。

import { ROCK_BENCHMARKS } from './rock-benchmarks.js';
import { ROCKS, SLOPES, SOFT } from './rock-scenes.js';

const $ = (id) => document.getElementById(id);
const worker = () => new Worker(new URL('./rock-lab-worker.js', import.meta.url), { type: 'module' });
const flume = worker(), checker = worker();
const ROCK = [138, 124, 106], HARD = [92, 84, 80], GRAVEL = [224, 160, 92], WATER = [70, 165, 190], STONE = '#ffd9a0';
/** tools/waterfall-experiment.mjs の結果。[条件, 段差の数, 間隔 m, 落差の中央値 cm] */
const TRIALS = [
  ['標準（マス 2.4 cm）', 12, 0.6, 31],
  ['石の跳ね方の乱数を変える', 13, 0.57, 27],
  ['マス 5 cm', 12, 0.61, 29],
  ['マス 1.6 cm（長さ5 m）', 8, 0.64, 26],
  ['マス 1.2 cm（長さ4 m）', 8, 0.52, 29],
  ['岩の早回しを100倍に', 14, 0.53, 34],
  ['傾き 6%', 17, 0.42, 16],
  ['傾き 1%、砂利 1 kg', 3, 0.41, 10],
  ['砂利なし', 0, 0, 0],
  ['砂利が岩を覆う効果なし', 3, 0.19, 140],
];
const state = { slope: 'steep', gravel: 3.3, rock: 'even', pace: 3, playing: true };
let latest = null, row = 6;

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
  flume.postMessage({ type: 'play', playing: on });
}
const start = () => { flume.postMessage({ type: 'start', slope: state.slope, gravel: state.gravel, rock: state.rock }); play(true); };
choose('slopes', Object.entries(SLOPES).map(([id, s]) => [id, s[0]]), 'slope', start);
choose('gravels', [[0, 'なし'], [1, '1 kg'], [3.3, '3.3 kg'], [10, '10 kg']], 'gravel', start);
choose('rocks', Object.entries(ROCKS).map(([id, r]) => [id, r[0]]), 'rock', start);
choose('paces', [[1, '実時間'], [3, '3倍'], [10, '10倍']], 'pace', () => flume.postMessage({ type: 'pace', pace: state.pace }));
$('play').onclick = () => play(!state.playing);
$('again').onclick = start;
const swatch = (color, text) => `<span><i class="swatch" style="background:${color}"></i>${text}</span>`;
$('legend').innerHTML = swatch(`rgb(${ROCK})`, '岩') + swatch(`rgb(${HARD})`, '硬い層') + swatch(`rgb(${GRAVEL})`, '積もった砂利') + swatch(`rgb(${WATER})`, '水') + swatch(STONE, '動いている石');

/** 画面の大きさに合わせてキャンバスを用意する */
function canvas(id, ratio) {
  const c = $(id), w = c.clientWidth, h = Math.round(w * ratio), k = Math.min(2, devicePixelRatio || 1);
  if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); c.style.height = `${h}px`; }
  const ctx = c.getContext('2d');
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function side() {
  const { nx, dx, slope, bare, rest, surface, depth, stones, size } = latest, long = nx * dx;
  const high = 0.25, low = -slope * long - 0.75, { ctx, w, h } = canvas('side', (high - low) / long), scale = w / long;
  const X = (x) => (x + 0.5) * dx * scale, Y = (z) => (high - z) * scale, at = (a, x) => a[row * nx + x];
  const area = (top) => {
    ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(0, Y(top(0)));
    for (let x = 0; x < nx; x++) ctx.lineTo(X(x), Y(top(x)));
    ctx.lineTo(w, Y(top(nx - 1))); ctx.lineTo(w, h); ctx.closePath();
  };
  area((x) => Math.max(at(bare, x) + at(rest, x), at(depth, x) > 1e-3 ? at(surface, x) : -9)); ctx.fillStyle = `rgb(${WATER})`; ctx.fill();
  area((x) => at(bare, x) + at(rest, x)); ctx.fillStyle = `rgb(${GRAVEL})`; ctx.fill();
  area((x) => at(bare, x)); ctx.fillStyle = `rgb(${ROCK})`; ctx.fill();
  if (state.rock === 'layers') {
    ctx.save(); ctx.clip(); ctx.fillStyle = `rgb(${HARD})`;
    for (let z = Math.floor(low / 0.25) * 0.25; z < high; z += 0.25) ctx.fillRect(0, Y(z + 0.1), w, 0.1 * scale);
    ctx.restore();
  }
  // もとの川底
  ctx.beginPath(); ctx.moveTo(0, Y(0)); ctx.lineTo(w, Y(-slope * long));
  ctx.strokeStyle = 'rgba(246,243,234,.45)'; ctx.setLineDash([4, 5]); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = STONE;
  for (let n = 0; n < stones.length; n += 3) {
    if (Math.abs(stones[n + 1] / dx - row) > 1) continue;
    ctx.beginPath(); ctx.arc((stones[n] + dx / 2) * scale, Y(stones[n + 2] + size / 2), Math.max(1.5, (size / 2) * scale), 0, 7); ctx.fill();
  }
}

const small = document.createElement('canvas');
function plan() {
  const { nx, ny, dx, cut, rest, bare, depth, stones, size } = latest, { ctx, w, h } = canvas('plan', ny / nx);
  small.width = nx; small.height = ny;
  const c = small.getContext('2d'), image = c.createImageData(nx, ny), p = image.data;
  for (let i = 0; i < nx * ny; i++) {
    const hard = state.rock === 'layers' && ROCKS.layers[1](0, 0, bare[i]) > SOFT, dark = 1 / (1 + Math.max(0, cut[i]) * 4.5);
    const cover = 1 - Math.exp(-rest[i] / 0.02), wet = Math.min(0.5, depth[i] * 1.6);
    for (let q = 0; q < 3; q++) {
      const own = (hard ? HARD : ROCK)[q] * 1.25 * dark;
      p[i * 4 + q] = (own + (GRAVEL[q] - own) * cover) * (1 - wet) + WATER[q] * wet * (0.35 + 0.65 * dark);
    }
    p[i * 4 + 3] = 255;
  }
  c.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, w, h);
  ctx.fillStyle = STONE;
  const scale = w / (nx * dx);
  for (let n = 0; n < stones.length; n += 3) { ctx.beginPath(); ctx.arc((stones[n] + dx / 2) * scale, (stones[n + 1] + dx / 2) * scale, Math.max(1, (size / 2) * scale), 0, 7); ctx.fill(); }
  ctx.strokeStyle = 'rgba(246,243,234,.8)'; ctx.setLineDash([6, 6]);
  ctx.beginPath(); ctx.moveTo(0, ((row + 0.5) / ny) * h); ctx.lineTo(w, ((row + 0.5) / ny) * h); ctx.stroke(); ctx.setLineDash([]);
}

function draw() {
  if (!latest) return;
  side(); plan();
  const drops = latest.drops[row], most = Math.max(0, ...drops.map((d) => d.drop));
  $('age').textContent = `${(latest.age / 3600).toFixed(1)}時間`;
  $('mean').textContent = `${(latest.mean * 100).toFixed(1)} cm`;
  $('drop').textContent = drops.length ? `${(most * 100).toFixed(0)} cm` : 'なし';
  $('covered').textContent = `${(latest.covered * 100).toFixed(0)}%`;
}
flume.onmessage = ({ data }) => {
  latest = data;
  requestAnimationFrame(() => { draw(); flume.postMessage({ type: 'drawn' }); });
};
$('plan').onpointerdown = (e) => {
  if (!latest) return;
  const r = $('plan').getBoundingClientRect();
  row = Math.min(latest.ny - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * latest.ny)));
  draw();
};

// 答え合わせ
$('trials').innerHTML = TRIALS.map(([name, count, gap, drop]) => `<tr><td>${name}</td><td>${count}</td><td>${gap ? `${gap.toFixed(2)} m` : '–'}</td><td>${drop ? `${drop} cm` : '–'}</td></tr>`).join('');
$('tests').innerHTML = Object.entries(ROCK_BENCHMARKS).map(([id, b]) => `<article id="test-${id}"><h3>${b.name}</h3><p class="verdict">計算中</p><svg role="img" aria-label="${b.name}の、式と計算の比較"></svg><p>${b.about}</p></article>`).join('');
const plots = {};
function plot(id) {
  const svg = $(`test-${id}`).querySelector('svg'), { x, got, want } = plots[id], b = ROCK_BENCHMARKS[id];
  const w = svg.clientWidth, h = svg.clientHeight, left = 44, bottom = h - 40, high = Math.max(...got, ...want), wide = x.at(-1) * 1.04;
  const X = (v) => left + (v / wide) * (w - left), Y = (v) => bottom - (v / high) * (bottom - 26);
  svg.innerHTML = `<line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    <path d="${want.map((v, i) => `${i ? 'L' : 'M'}${X(x[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="var(--ink)" stroke-width="2"/>
    ${got.map((v, i) => `<circle cx="${X(x[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="4" fill="var(--water)" stroke="var(--bg)" stroke-width="2"><title>${x[i]}：計算 ${v.toPrecision(3)}、式 ${want[i].toPrecision(3)}</title></circle>`).join('')}
    <text x="0" y="12">${b.axis}</text><text x="${left - 6}" y="32" text-anchor="end">${high.toPrecision(2)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">0</text>
    ${[x[0], x.at(-1)].map((v) => `<text x="${X(v)}" y="${bottom + 16}" text-anchor="middle">${v}</text>`).join('')}
    <text x="${w}" y="${h - 4}" text-anchor="end">${b.across}</text>`;
}
checker.onmessage = ({ data }) => {
  if (data.type === 'capacity') {
    $('capacity').innerHTML = data.list.map((c) => `<tr><td>${c.shields.toFixed(3)}</td><td>${c.ratio.toFixed(1)}倍</td></tr>`).join('');
    return;
  }
  plots[data.id] = data.plot;
  $(`test-${data.id}`).querySelector('.verdict').textContent = `${data.error < ROCK_BENCHMARKS[data.id].limit ? '合格' : '不合格'}　誤差 ${data.error < 0.001 ? '0.1%未満' : `最大${(data.error * 100).toFixed(0)}%`}`;
  plot(data.id);
};
addEventListener('resize', () => { Object.keys(plots).forEach(plot); draw(); });

start();
checker.postMessage({ type: 'check' });
