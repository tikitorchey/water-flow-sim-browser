// detail-lab.html の画面。計算はすべて Worker に任せる。

import { DETAIL_BENCHMARKS, FIELD, HOLE_RESULTS, POOL_RESULTS, POOL_RUNS } from './detail-benchmarks.js';

const $ = (id) => document.getElementById(id);
const worker = () => new Worker(new URL('./detail-lab-worker.js', import.meta.url), { type: 'module' });
const digger = worker(), checker = worker();
const ROCK = [125, 114, 99], EDGE = [178, 164, 142], CALM = [22, 62, 74], FAST = [196, 246, 240], STONE = '#e8b04a', STONE_EDGE = '#5b3f12';

/** 選べる条件。[状態の名前, 見出し, [[値, 表示], ...]] */
const CONTROLS = {
  pool: [
    ['grain', '砂利の粒', [[0.0024, '2.4 mm'], [0.007, '7 mm']]],
    ['sand', '砂利の量（1秒あたり）', [[0, 'なし'], [0.003, '3 g'], [0.009, '9 g'], [0.045, '45 g']]],
    ['drop', '滝の落差', [[0.2, '20 cm'], [0.42, '42 cm'], [0.8, '80 cm']]],
  ],
  hole: [
    ['spin', '渦の速さ（いちばん速い所）', [[2, '2 m/秒'], [4, '4 m/秒'], [6, '6 m/秒']]],
    ['stone', '石の直径', [[0.01, '1 cm'], [0.02, '2 cm'], [0.04, '4 cm']]],
    ['stones', '石の数', [[10, '10個'], [60, '60個'], [200, '200個']]],
    ['grows', '渦の大きさ', [[false, '一定のまま'], [true, '穴と一緒に広がる']]],
  ],
};
const state = { kind: 'pool', grain: 0.0024, sand: 0.009, drop: 0.42, spin: 4, stone: 0.02, stones: 60, grows: false, playing: true };
let latest = null;

const setups = {
  pool: () => ({ ...POOL_RUNS[0].setup, size: state.grain, each: state.grain < 0.004 ? 4 : 1, sand: state.sand, drop: state.drop, dx: 0.0025, pace: 1e-3 }),
  hole: () => ({ spin: state.spin, size: state.stone, stones: state.stones, grows: state.grows, strength: 7e6, start: state.stone * 10, dx: state.stone, radius: state.stone * 45, depth: state.stone * 60, pace: state.stone * 0.1 }),
};

function group(box, options, key, change) {
  $(box).replaceChildren(...options.map(([value, label]) => {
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
function controls() {
  $('controls').innerHTML = CONTROLS[state.kind].map(([key, title]) => `<h3 id="${key}Label">${title}</h3><div class="seg" id="${key}s" role="group" aria-labelledby="${key}Label"></div>`).join('');
  for (const [key, , options] of CONTROLS[state.kind]) group(`${key}s`, options, key, start);
}
function play(on) {
  state.playing = on;
  $('play').textContent = on ? '止める' : '動かす';
  digger.postMessage({ type: 'play', playing: on });
}
function start() {
  $('state').textContent = '';
  latest = null;
  digger.postMessage({ type: 'start', kind: state.kind, setup: setups[state.kind]() });
  $('widthLabel').textContent = state.kind === 'pool' ? '平均の直径' : '口の直径';
  $('chartTitle').textContent = state.kind === 'pool' ? '滝つぼが深くなる様子' : '甌穴の直径と深さ';
  $('chartNote').textContent = state.kind === 'pool' ? (matched() ? '丸は、同じ条件の水槽実験で測られた深さです。時間の目盛りは、右へ行くほど詰まっています。' : 'この条件の水槽実験はありません。時間の目盛りは、右へ行くほど詰まっています。')
    : '帯は、野外の甌穴で測られた直径÷深さの範囲（0.44〜2.73）、線は川の甌穴およそ2,050個の平均的な関係です（Ji ら、2018）。';
  $('map').setAttribute('aria-label', state.kind === 'pool' ? '滝つぼを縦に切った断面' : '甌穴を縦に切った断面');
  play(true);
}
/** 水槽実験の1回目と同じ条件か */
const matched = () => state.grain === 0.0024 && state.sand === 0.009 && state.drop === 0.42;

group('kinds', [['pool', '滝つぼ'], ['hole', '甌穴']], 'kind', () => { controls(); start(); });
$('play').onclick = () => play(!state.playing);
$('again').onclick = start;

const small = document.createElement('canvas');
function draw() {
  if (!latest) return;
  const { nr, nz, dx, rockRows, speed, rock, bed, grains, size } = latest, map = $('map'), px = Math.round(map.clientWidth * Math.min(2, devicePixelRatio || 1));
  // 掘れた範囲が大きく見えるように、下と左右の余白を切る
  const show = Math.min(nz, Math.max(Math.round(nr * 1.2), Math.ceil(latest.shape.depth / dx) + 8 + nz - rockRows)), high = Math.round((px * show) / (2 * nr));
  if (map.width !== px || map.height !== high) { map.width = px; map.height = high; map.style.aspectRatio = `${px} / ${high}`; }
  small.width = 2 * nr; small.height = show;
  const ctx = small.getContext('2d'), image = ctx.createImageData(2 * nr, show), p = image.data;
  const top = state.kind === 'pool' ? Math.sqrt(0.46 ** 2 + 19.62 * state.drop) : state.spin;
  for (let y = 0; y < show; y++) {
    const k = nz - 1 - y;
    for (let i = 0; i < nr; i++) {
      const c = k * nr + i, solid = Math.min(1, Math.max(0, (rock[c] - 0.25) * 2)), t = Math.min(1, Math.sqrt(speed[c] / top));
      const stripe = (k >> 2) & 1 ? 1 : 0.94;
      for (const x of [nr + i, nr - 1 - i]) {
        const o = (y * 2 * nr + x) * 4;
        for (let q = 0; q < 3; q++) {
          const water = bed[c] ? 60 : CALM[q] + (FAST[q] - CALM[q]) * t, stone = ROCK[q] * stripe + (EDGE[q] - ROCK[q]) * Math.max(0, 1 - Math.abs(rock[c] - 0.6) * 4);
          p[o + q] = water + (stone - water) * solid;
        }
        p[o + 3] = 255;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  const big = map.getContext('2d'), s = px / (2 * nr) / dx, Y = (z) => (nz * dx - z) * s;
  big.imageSmoothingEnabled = true; big.imageSmoothingQuality = 'high';
  big.drawImage(small, 0, 0, px, high);
  // 粒は、軸からの距離を保ったまま、断面の左右に並べて描く
  const r = Math.max(1.5, (size / 2) * s);
  big.fillStyle = STONE; big.strokeStyle = STONE_EDGE; big.lineWidth = Math.max(0.5, r * 0.18);
  for (let g = 0; g < grains.length; g += 3) {
    big.beginPath(); big.arc(px / 2 + Math.sign(grains[g] || 1) * Math.hypot(grains[g], grains[g + 1]) * s, Y(grains[g + 2]), r, 0, 7); big.fill(); if (r > 2.5) big.stroke();
  }
  // ものさし
  const unit = [0.02, 0.05, 0.1, 0.2, 0.5].find((v) => v * s > px * 0.14) ?? 0.5, ratio = px / map.clientWidth;
  big.fillStyle = '#f6f3ea'; big.font = `${14 * ratio}px "Zen Kaku Gothic New", sans-serif`;
  big.fillRect(16 * ratio, high - 18 * ratio, unit * s, 3 * ratio); big.fillText(`${unit * 100} cm`, 16 * ratio, high - 26 * ratio);
}

const path = (a) => a.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
const text = (x, y, s, anchor = 'start') => `<text x="${x}" y="${y}" text-anchor="${anchor}">${s}</text>`;
/** 滝つぼの深さと時間の図。runs は [{ points: [[h, cm]], color, dots }] */
function depthChart(svg, runs, end, deep) {
  const w = svg.clientWidth, h = svg.clientHeight, left = 44, top = 14, bottom = h - 26;
  const X = (t) => left + Math.sqrt(Math.min(1, t / end)) * (w - left - 14), Y = (d) => top + (d / deep) * (bottom - top);
  svg.innerHTML = [0, 0.5, 1].map((f) => `<line x1="${left}" x2="${w}" y1="${Y(f * deep)}" y2="${Y(f * deep)}" stroke="var(--line)"/>${text(left - 6, Y(f * deep) + 5, (f * deep).toFixed(0), 'end')}`).join('')
    + [0.04, 0.25, 1].map((f) => text(X(f * end), h - 6, `${+(f * end).toPrecision(2)}時間`, f === 1 ? 'end' : 'middle')).join('') + text(left + 4, bottom - 6, '深さ（cm）')
    + runs.map(({ points, color, dots, dash }) => (dots ? points.map(([t, d]) => `<circle cx="${X(t).toFixed(1)}" cy="${Y(d).toFixed(1)}" r="4" fill="var(--bg)" stroke="${color}" stroke-width="2"><title>${t}時間：${d} cm</title></circle>`).join('') : `<path d="${path(points.map(([t, d]) => [X(t), Y(d)]))}" fill="none" stroke="${color}" stroke-width="2.5"${dash ? ' stroke-dasharray="5 5"' : ''}/>`)).join('');
}
/** 直径（縦）と深さ（横）の図 */
function sizeChart(svg, lines, dots, most) {
  const w = svg.clientWidth, h = svg.clientHeight, left = 44, top = 14, bottom = h - 26, wide = most * 1.6;
  const X = (d) => left + Math.min(1, d / most) * (w - left - 14), Y = (d) => bottom - Math.min(1, d / wide) * (bottom - top);
  const [low, high] = FIELD.range, edge = wide / high;
  svg.innerHTML = `<path d="M${X(0)} ${Y(0)}L${X(edge)} ${Y(wide)}L${X(most)} ${Y(wide)}L${X(most)} ${Y(low * most)}Z" fill="var(--panel)"/>
    <line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    <path d="M${X(0)} ${Y(FIELD.base)}L${X(most)} ${Y(FIELD.base + FIELD.slope * most)}" stroke="var(--ink)" stroke-width="2" fill="none"/>`
    + text(left - 6, top + 6, wide.toFixed(0), 'end') + text(left - 6, bottom, '0', 'end') + text(left + 4, top + 6, '口の直径（cm）') + text(w, h - 6, `深さ ${most} cm`, 'end')
    + lines.map((points) => `<path d="${path(points.map(([d, m]) => [X(d), Y(m)]))}" fill="none" stroke="var(--water)" stroke-width="2.5"/>`).join('')
    + dots.map(([d, m, label]) => `<circle cx="${X(d).toFixed(1)}" cy="${Y(m).toFixed(1)}" r="5" fill="var(--water)" stroke="var(--bg)" stroke-width="1.5"><title>${label}</title></circle>`).join('');
}
function chart() {
  if (!latest) return;
  const { track } = latest;
  if (state.kind === 'pool') {
    const end = Math.max(20, track.at(-1)[0] / 3600), real = matched() ? POOL_RUNS[0].measured.filter(([t]) => t <= end).map(([t, d]) => [t, d]) : [];
    depthChart($('chart'), [{ points: track.map(([t, d]) => [t / 3600, d * 100]), color: 'var(--water)' }, { points: real, color: 'var(--ink)', dots: true }], end, 30);
  } else {
    const most = Math.max(60, Math.ceil((track.at(-1)[1] * 100) / 20) * 20);
    sizeChart($('chart'), [track.map(([, d, , m]) => [d * 100, m * 200])], [[track.at(-1)[1] * 100, track.at(-1)[3] * 200, '今の大きさ']], most);
  }
}

$('legend').innerHTML = `<span><i style="width:44px;height:10px;border-radius:5px;background:linear-gradient(90deg,rgb(${CALM}),rgb(${FAST}))"></i>水の速さ（明るいほど速い）</span><span><i class="swatch" style="background:rgb(${ROCK})"></i>岩</span><span><i class="swatch" style="background:${STONE};border-radius:50%"></i>砂利（2.4 mmのときは、1つで4粒分）</span>`;

const long = (s) => (s < 3600 * 48 ? `${(s / 3600).toFixed(1)}時間` : s < 86400 * 730 ? `${Math.round(s / 86400).toLocaleString()}日` : `${(s / 3.15576e7).toFixed(s < 3.2e8 ? 1 : 0)}年`);
const size = (m) => `${(m * 100).toFixed(1)} cm`;
digger.onmessage = ({ data }) => {
  latest = data;
  requestAnimationFrame(() => { draw(); chart(); digger.postMessage({ type: 'drawn' }); });
  $('age').textContent = long(data.age);
  if (data.done) $('state').textContent = data.shape.depth > setups.hole().start * 0.7 ? '育ち終わりました。底の流れが弱くなり、石がほとんど動きません。' : '石がほとんど動かず、くぼみのままです。渦を速くするか、石を小さくすると育ちます。';
  $('play').disabled = data.done;
  $('haste').textContent = data.done ? '–' : `${Math.round(+data.haste.toPrecision(2)).toLocaleString()}倍`;
  $('depth').textContent = size(data.shape.depth);
  $('width').textContent = size(2 * (state.kind === 'pool' ? data.shape.radius : data.shape.mouth));
};

// 答え合わせ
$('tests').innerHTML = Object.entries(DETAIL_BENCHMARKS).map(([id, b]) => `<article id="test-${id}"><h3>${b.name}</h3><p class="verdict">計算中</p><svg role="img" aria-label="${b.name}の比較"></svg><p>${b.about}</p></article>`).join('');
const plots = {};
function plot(id) {
  const svg = $(`test-${id}`).querySelector('svg'), { x, got, want = [], points = [] } = plots[id], b = DETAIL_BENCHMARKS[id];
  const w = svg.clientWidth, h = svg.clientHeight, left = 44, bottom = h - 22, logs = id === 'fall', f = logs ? Math.log : (v) => v;
  const x0 = logs ? f(x[0]) : 0, x1 = f(x.at(-1)), high = Math.max(...got, ...want, ...points.map((q) => q[1])) * 1.05;
  const X = (v) => left + 6 + ((f(v) - x0) / (x1 - x0)) * (w - left - 14), Y = (v) => bottom - (Math.max(0, v) / high) * (bottom - 10);
  svg.innerHTML = `<line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    ${want.length ? `<path d="${path(want.map((v, i) => [X(x[i]), Y(v)]))}" fill="none" stroke="var(--ink)" stroke-width="2"/>` : ''}
    ${got.map((v, i) => `<circle cx="${X(x[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3" fill="var(--water)" stroke="var(--bg)"><title>${v.toPrecision(3)}</title></circle>`).join('')}
    ${points.map(([a, v, label]) => `<circle cx="${X(a).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="5" fill="none" stroke="var(--ink)" stroke-width="2"><title>${label} ${v}</title></circle>`).join('')}
    ${text(left - 6, 14, high.toPrecision(2), 'end')}${text(left - 6, bottom, '0', 'end')}${text(left + 8, 12, b.axis)}${text(w, h - 4, `${b.unit} → ${x.at(-1)}`, 'end')}`;
}
checker.onmessage = ({ data }) => {
  const b = DETAIL_BENCHMARKS[data.id];
  plots[data.id] = data.plot;
  $(`test-${data.id}`).querySelector('.verdict').textContent = `${data.error < b.limit ? '合格' : '不合格'}　誤差 ${(data.error * 100).toFixed(1)}%`;
  plot(data.id);
};

// 時間のかかる照合は、tools/ で計算した結果を載せる
$('pools').innerHTML = POOL_RUNS.map((r, i) => `<h3 style="margin-top:20px">${r.name}</h3><svg id="pool-${i}" role="img" aria-label="${r.name}の滝つぼの深さ。実験と計算" style="height:220px"></svg><p>${POOL_RESULTS[i].note}</p>`).join('');
$('holes').innerHTML = `<p>${HOLE_RESULTS.about}</p><svg id="hole-chart" role="img" aria-label="甌穴の直径と深さ。野外の実測の範囲と計算" style="height:260px"></svg>
  <table><thead><tr><th>渦</th><th>石</th><th>マス</th><th>直径</th><th>深さ</th><th>直径÷深さ</th></tr></thead><tbody>${HOLE_RESULTS.runs.map((r) => `<tr><td>${r.spin} m/秒</td><td>${r.stone} cm×${r.stones}</td><td>${r.cell} cm</td><td>${r.mouth} cm</td><td>${r.depth} cm</td><td>${(r.mouth / r.depth).toFixed(1)}</td></tr>`).join('')}</tbody></table><p style="margin-top:12px">${HOLE_RESULTS.note}</p>`;
function results() {
  POOL_RUNS.forEach((r, i) => depthChart($(`pool-${i}`), [{ points: POOL_RESULTS[i].depth, color: 'var(--water)' }, { points: r.measured.map(([t, d]) => [t, d]), color: 'var(--ink)', dots: true }], r.measured.at(-1)[0], 25));
  sizeChart($('hole-chart'), [], HOLE_RESULTS.runs.map((r) => [r.depth, r.mouth, `渦 ${r.spin} m/秒、石 ${r.stone} cm×${r.stones}：直径 ${r.mouth} cm、深さ ${r.depth} cm`]), 80);
}
addEventListener('resize', () => { Object.keys(plots).forEach(plot); results(); if (latest) { draw(); chart(); } });

controls();
results();
start();
checker.postMessage({ type: 'check' });
