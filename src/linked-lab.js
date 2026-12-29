// linked-lab.html の画面。計算はすべて Worker に任せる。

import { LINKED_BENCHMARKS } from './linked-benchmarks.js';
import { GRAINS, ROCKS } from './linked-scenes.js';

const $ = (id) => document.getElementById(id);
const worker = () => new Worker(new URL('./linked-lab-worker.js', import.meta.url), { type: 'module' });
const valley = worker(), checker = worker();
const COLORS = [[224, 123, 57], [239, 210, 122], [154, 134, 216]]; // 砂利・砂・泥
const SOFT = [125, 114, 99], HARD = [160, 80, 58], WATER = [70, 165, 190], BOULDER = [196, 192, 184];
/** 実験の石の削れやすさ（Attal & Lavé, 2006 の表1、1 kmあたりの重さの減り）と、一般的な引張強度の目安 */
const STONES = { 1: '片岩・軟らかい砂岩 1.7〜31%', 2: '片岩・軟らかい砂岩 1.7〜31%', 5: '石灰岩 0.5〜2.6%、片麻岩 0.4〜1.4%', 10: '花崗岩 0.4%', 20: '珪岩 0.15%' };
const state = { rock: 'layers', supply: 0.05, haste: 1000, flood: 0.1, walls: true, falls: true, slopes: true, blocks: true, gsi: 50, mode: 'surface', playing: true, section: 50 };
let latest = null, start = null, hard = null;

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
  valley.postMessage({ type: 'play', playing: on });
}
const restart = () => {
  start = null; hard = null;
  valley.postMessage({ type: 'start', rock: state.rock, supply: state.supply, rockHaste: state.haste, flood: state.flood, walls: state.walls, falls: state.falls, slopes: state.slopes, blocks: state.blocks, gsi: state.gsi });
  $('note').textContent = ROCKS[state.rock].note + '。';
  play(true);
};
choose('rocks', Object.entries(ROCKS).map(([id, r]) => [id, r.name]), 'rock', restart);
choose('supplies', [[0.01, '少ない 0.01 m³'], [0.05, '中くらい 0.05 m³'], [0.15, '多い 0.15 m³']], 'supply', restart);
choose('hastes', [[300, '300倍'], [1000, '1000倍'], [3000, '3000倍（粗い）']], 'haste', restart);
choose('floods', [[1, '一年中（0.0.8）'], [0.1, '1割（実際の川の中央値）'], [0.03, '3%']], 'flood', restart);
choose('walls', [[true, '崩れる'], [false, '崩れない（0.0.2）']], 'walls', restart);
choose('drops', [[true, '水が宙に飛ぶ'], [false, '飛ばない（0.0.3）']], 'falls', restart);
choose('hills', [[true, '風化し、雨が流す'], [false, '変わらない（0.0.6）']], 'slopes', restart);
choose('blockChoice', [[true, 'はがれて大岩になる'], [false, 'はがれない（0.0.7）']], 'blocks', restart);
choose('joints', [[75, '少ない'], [50, 'ふつう'], [25, '多い']], 'gsi', restart);
choose('modes', [['surface', '地表'], ['cut', '削れた深さ']], 'mode', () => { legend(); draw(); });
$('play').onclick = () => play(!state.playing);
$('again').onclick = restart;

function legend() {
  const item = (color, text) => `<span><i class="swatch" style="background:rgb(${color})"></i>${text}</span>`;
  $('legend').innerHTML = (state.mode === 'surface'
    ? item(SOFT, 'むき出しの軟らかい岩') + item(HARD, 'むき出しの硬い層') + GRAINS.map((g, k) => item(COLORS[k], `${g.name}が積もった所`)).join('') + item(BOULDER, '大岩')
    : item([60, 56, 50], '削れていない') + item([250, 120, 70], '5 m') + item([255, 240, 200], '10 m以上')) + item(WATER, '水');
}

/** 削れた深さの色 */
function heat(v) {
  const t = Math.min(1, v / 10);
  return t < 0.5 ? [60 + 380 * t, 56 + 128 * t, 50 + 40 * t] : [250 + 10 * (t - 0.5), 120 + 240 * (t - 0.5), 70 + 260 * (t - 0.5)];
}

const small = document.createElement('canvas');
function draw() {
  if (!latest) return;
  const { nx, ny, depth, thick, ground, mix, cut, hard } = latest;
  // 左が上流になるように、縦横を入れ替えて描く
  small.width = ny; small.height = nx;
  const ctx = small.getContext('2d'), image = ctx.createImageData(ny, nx), p = image.data;
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) {
      const i = y * nx + x, o = (x * ny + y) * 4;
      const gy = ground[Math.min(ny - 1, y + 1) * nx + x] - ground[Math.max(0, y - 1) * nx + x];
      const gx = ground[y * nx + Math.min(nx - 1, x + 1)] - ground[y * nx + Math.max(0, x - 1)];
      const light = 0.8 + 0.35 * Math.max(-1, Math.min(1, (gx + gy) * 0.4));
      let c;
      if (state.mode === 'cut') c = heat(cut[i]);
      else {
        c = hard[i] ? HARD : SOFT;
        const cover = Math.min(1, thick[i] / 0.2);
        if (cover > 0.05) {
          const own = [0, 1, 2].map((q) => COLORS.reduce((a, col, k) => a + col[q] * mix[i * 3 + k], 0));
          c = c.map((v, q) => v + (own[q] - v) * cover);
        }
        if (latest.cover && latest.cover[i] > 0.02) c = c.map((v, q) => v + (BOULDER[q] - v) * Math.min(1, latest.cover[i]));
      }
      const wet = depth[i] > 0.05 ? Math.min(0.7, 0.15 + depth[i] * 0.25) : 0;
      for (let q = 0; q < 3; q++) p[o + q] = c[q] * light * (1 - wet) + WATER[q] * wet;
      p[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const map = $('valley'), big = map.getContext('2d');
  big.imageSmoothingEnabled = false;
  big.drawImage(small, 0, 0, map.width, map.height);
  // 横断面の位置
  const sx = ((state.section + 0.5) / ny) * map.width;
  big.strokeStyle = 'rgba(255,255,255,0.85)'; big.setLineDash([6, 5]); big.lineWidth = 2;
  big.beginPath(); big.moveTo(sx, 0); big.lineTo(sx, map.height); big.stroke(); big.setLineDash([]);
  // 水が縁から宙に飛ぶ所（落差1 m以上）。縁の下流側に線を引く
  if (latest.lips) {
    const cw = map.width / ny, ch = map.height / nx;
    big.strokeStyle = 'rgba(255,255,255,0.95)'; big.lineWidth = 3;
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) {
      if (latest.lips[y * nx + x] < 1) continue;
      big.beginPath(); big.moveTo((y + 1) * cw, x * ch + 1); big.lineTo((y + 1) * cw, (x + 1) * ch - 1); big.stroke();
    }
  }
  profile();
  section();
}

/**
 * 断面に描く硬い層。cells は断面に並ぶマス、x0・x1 は k 番目のマスの左右の端、Y は高さを縦の位置に直す。
 * 岩盤の形 rockPath で切り抜く
 */
function hardLayer(id, rockPath, cells, x0, x1, Y) {
  if (!hard) return '';
  const upper = [], lower = [];
  cells.forEach((i, k) => {
    upper.push(`${x0(k).toFixed(1)} ${Y(hard.hi[i]).toFixed(1)}L${x1(k).toFixed(1)} ${Y(hard.hi[i]).toFixed(1)}`);
    lower.unshift(`${x1(k).toFixed(1)} ${Y(hard.lo[i]).toFixed(1)}L${x0(k).toFixed(1)} ${Y(hard.lo[i]).toFixed(1)}`);
  });
  return `<clipPath id="${id}"><path d="${rockPath}"/></clipPath><path d="M${upper.join('L')}L${lower.join('L')}Z" fill="#a0503a" clip-path="url(#${id})"/>`;
}

/** 谷を横切る断面。元の地面、岩盤、堆積物、水面 */
function section() {
  const { nx, dx, depth, thick, ground } = latest, y = state.section, svg = $('section'), w = svg.clientWidth, h = svg.clientHeight;
  const rock = [], bed = [], top = [], first = [], piled = [];
  for (let x = 0; x < nx; x++) {
    const i = y * nx + x, big = latest.rocks ? latest.rocks[i] : 0;
    bed.push(ground[i]); piled.push(ground[i] - thick[i]); rock.push(ground[i] - thick[i] - big); top.push(ground[i] + (depth[i] > 0.02 ? depth[i] : 0));
    first.push(start ? start[i] : ground[i]);
  }
  const low = Math.min(...rock) - 1, high = Math.max(...top, ...first) + 1, left = 34, bottom = h - 22;
  // 高さは横より引き伸ばす。その倍率は図に書く
  const across = (w - left) / (nx * dx), up = (bottom - 8) / Math.max(1, high - low), stretch = up / across;
  const Y = (v) => bottom - (v - low) * up;
  const steps = (a) => a.map((v, k) => `${(left + k * dx * across).toFixed(1)} ${Y(v).toFixed(1)}L${(left + (k + 1) * dx * across).toFixed(1)} ${Y(v).toFixed(1)}`).join('L');
  const right = w;
  const under = (a) => `M${steps(a)}L${right} ${bottom}L${left} ${bottom}Z`;
  const band = hardLayer('secClip', under(rock), Array.from({ length: nx }, (_, x) => y * nx + x), (k) => left + k * dx * across, (k) => left + (k + 1) * dx * across, Y);
  svg.innerHTML = `<path d="${under(top)}" fill="rgb(${WATER})"/><path d="${under(bed)}" fill="rgb(${COLORS[1]})"/><path d="${under(piled)}" fill="rgb(${BOULDER})"/><path d="${under(rock)}" fill="var(--bed)"/>${band}
    <path d="M${steps(first)}" fill="none" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="5 4"/>
    <text x="${left - 6}" y="${Y(high) + 10}" text-anchor="end">${high.toFixed(0)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(0)}</text>
    <text x="${left}" y="${h - 4}">高さ（m）。上流から ${((y + 0.5) * dx).toFixed(0)} m の断面</text><text x="${right}" y="${h - 4}" text-anchor="end">幅 ${(nx * dx).toFixed(0)} m、高さは${stretch.toFixed(1)}倍に引き伸ばし</text>`;
}

/** 各断面でいちばん低い所をつないだ、谷底の縦断面 */
function profile() {
  const { nx, ny, dx, depth, thick, ground } = latest, svg = $('profile'), w = svg.clientWidth, h = svg.clientHeight;
  const rock = [], bed = [], top = [], first = [], lowest = [], piled = [];
  for (let y = 0; y < ny; y++) {
    let best = 0;
    for (let x = 1; x < nx; x++) if (ground[y * nx + x] < ground[y * nx + best]) best = x;
    const i = y * nx + best;
    lowest.push(i);
    const big = latest.rocks ? latest.rocks[i] : 0;
    bed.push(ground[i]); piled.push(ground[i] - thick[i]); rock.push(ground[i] - thick[i] - big); top.push(ground[i] + (depth[i] > 0.02 ? depth[i] : 0));
    let deepest = Infinity;
    for (let x = 0; x < nx; x++) deepest = Math.min(deepest, start ? start[y * nx + x] : ground[i]);
    first.push(deepest);
  }
  const low = Math.min(...rock) - 1, high = Math.max(...top, ...first) + 1, left = 34, bottom = h - 22;
  const X = (k) => left + (k / (ny - 1)) * (w - left), Y = (v) => bottom - ((v - low) / (high - low)) * (bottom - 8);
  const line = (a) => a.map((v, k) => `${X(k).toFixed(1)} ${Y(v).toFixed(1)}`).join('L');
  const under = (a) => `M${line(a)}L${w} ${bottom}L${left} ${bottom}Z`;
  const band = hardLayer('rockClip', under(rock), lowest, X, X, Y);
  svg.innerHTML = `<path d="${under(top)}" fill="rgb(${WATER})"/><path d="${under(bed)}" fill="rgb(${COLORS[1]})"/><path d="${under(piled)}" fill="rgb(${BOULDER})"/><path d="${under(rock)}" fill="var(--bed)"/>${band}
    <path d="M${line(first)}" fill="none" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="5 4"/>
    <text x="${left - 6}" y="16" text-anchor="end">${high.toFixed(0)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(0)}</text>
    <text x="${left}" y="${h - 4}">高さ（m）　上流</text><text x="${w}" y="${h - 4}" text-anchor="end">下流 ${((ny * dx) / 1000).toFixed(2)} km</text>`;
}

const amount = (v) => (v >= 1e4 ? `${(v / 1e4).toFixed(1)}万` : v.toFixed(0));
valley.onmessage = ({ data }) => {
  if (data.type === 'start') { start = data.start; hard = data.hard; return; }
  latest = data;
  requestAnimationFrame(() => { draw(); valley.postMessage({ type: 'drawn' }); });
  $('date').textContent = `${data.date < 1000 ? data.date.toFixed(1) : (data.date / 1e4).toFixed(2) + '万'}年`;
  $('years').textContent = `${data.years.toFixed(1)}年`;
  $('deepest').textContent = `${data.deepest.toFixed(1)} m`;
  $('removed').textContent = `${amount(data.removed + (data.walls ? data.walls.chipped + data.walls.fallen + data.walls.slid : 0) + (data.drops ? data.drops.removed + data.drops.fallen : 0) + (data.hills ? data.hills.weathered + data.hills.faced + data.hills.fallen : 0))} m³`;
  $('hillside').textContent = data.hills ? `土になった岩 ${amount(data.hills.weathered)} m³、崖の面 ${amount(data.hills.faced)} m³、ひさし ${amount(data.hills.falls)}回、川へ ${amount(data.hills.toRiver)} m³` : '–';
  $('dropCount').textContent = data.drops ? (data.drops.count ? `${data.drops.count}か所、いちばん高い落差 ${data.drops.highest.toFixed(1)} m` : 'なし') : '–';
  $('plunge').textContent = data.drops ? `底 ${amount(data.drops.removed)} m³、裏の崩れ ${amount(data.drops.falls)}回 ${amount(data.drops.fallen)} m³` : '–';
  $('width').textContent = `${data.width.toFixed(0)} m`;
  $('falls').textContent = data.walls ? `${amount(data.walls.falls)}回、${amount(data.walls.fallen)} m³` : '–';
  $('blocks').textContent = data.blocks ? `${amount(data.blocks.rows)}列、${amount(data.blocks.removed)} m³` : '–';
  $('boulders').textContent = data.boulders ? `残り ${amount(data.boulders.stock)} m³（崩れた岩・はがれた塊から ${amount(data.boulders.entered)} m³、欠けて粒に ${amount(data.boulders.worn)} m³）。動いたいちばん大きな大岩 ${data.boulders.biggest ? `${data.boulders.biggest} m` : 'なし'}` : '–';
  $('slips').textContent = data.walls ? (data.walls.slips ? `${data.walls.slips}回、${amount(data.walls.slid)} m³` : 'なし') : '–';
  const hours = data.flood / 3600;
  $('flood').textContent = hours < 48 ? `${hours.toFixed(0)}時間` : `${(hours / 24).toFixed(0)}日`;
  $('ledger').innerHTML = data.ledger.map((l, k) => {
    const into = l.fed + l.made + l.gained - l.worn, off = Math.abs(l.bed + l.water + l.out - into);
    return `<tr><td><i class="swatch" style="background:rgb(${COLORS[k]})"></i>${GRAINS[k].name}</td><td>${amount(l.fed)}</td><td>${amount(l.made)}</td><td>${l.gained - l.worn >= 0 ? '+' : '−'}${amount(Math.abs(l.gained - l.worn))}</td><td>${amount(l.bed)}</td><td>${amount(l.water)}</td><td>${amount(l.out)}</td><td>${off < 1e-6 * Math.max(1, into) ? 'ほぼ0' : off.toExponential(1)}</td></tr>`;
  }).join('');
};
$('valley').onpointermove = $('valley').onpointerdown = (e) => {
  if (!latest) return;
  const { nx, ny, depth, thick, mix, cut, hard, rocks, sizes } = latest, r = $('valley').getBoundingClientRect();
  const y = Math.min(ny - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * ny))), x = Math.min(nx - 1, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * nx)));
  if (e.type === 'pointerdown') { state.section = y; draw(); }
  const i = y * nx + x, parts = GRAINS.map((g, k) => `${g.name}${Math.round(mix[i * 3 + k] * 100)}%`).join('、');
  $('probe').textContent = `${hard[i] ? '硬い層' : '軟らかい岩'}。岩は${cut[i].toFixed(1)} m削れた。${rocks && rocks[i] > 0.01 ? `大岩が厚さ ${rocks[i].toFixed(2)} m（いちばん大きいもので直径 ${sizes[i]} m）。` : ''}${thick[i] < 0.01 ? (rocks && rocks[i] > 0.01 ? '' : '岩がむき出し。') : `堆積物 ${thick[i].toFixed(2)} m（表面は${parts}）。`}${depth[i] > 0.02 ? `水深 ${depth[i].toFixed(2)} m。` : ''}`;
};

// 答え合わせ
$('tests').innerHTML = Object.entries(LINKED_BENCHMARKS).map(([id, b]) => `<article id="test-${id}"><h3>${b.name}</h3><p class="verdict">計算中</p><svg role="img" aria-label="${b.name}の、理論と計算の比較"></svg><p>${b.about}</p></article>`).join('');
const plots = {};
function plot(id) {
  const svg = $(`test-${id}`).querySelector('svg'), { x, got, want } = plots[id], b = LINKED_BENCHMARKS[id];
  const w = svg.clientWidth, h = svg.clientHeight, left = 40, bottom = h - 22;
  const low = Math.min(0, ...got, ...want), high = Math.max(...got, ...want), lo = Math.min(0, x[0]), hi = x.at(-1);
  const X = (v) => left + ((v - lo) / (hi - lo)) * (w - left), Y = (v) => bottom - ((v - low) / (high - low)) * (bottom - 10);
  const path = (a) => a.map((v, i) => `${i ? 'L' : 'M'}${X(x[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  svg.innerHTML = `<line x1="${left}" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--line)"/>
    <path d="${path(want)}" fill="none" stroke="var(--ink)" stroke-width="2"/>
    ${got.map((v, i) => `<circle cx="${X(x[i]).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3.5" fill="var(--water)" stroke="var(--bg)" stroke-width="1"><title>${x[i]}：計算 ${v.toFixed(3)}、理論 ${want[i].toFixed(3)}</title></circle>`).join('')}
    <text x="${left - 6}" y="14" text-anchor="end">${high.toFixed(high < 2 ? 2 : 0)}</text><text x="${left - 6}" y="${bottom}" text-anchor="end">${low.toFixed(0)}</text>
    <text x="${left}" y="${h - 4}">${b.axis}</text><text x="${w}" y="${h - 4}" text-anchor="end">${b.across}</text>`;
}
checker.onmessage = ({ data }) => {
  if (data.type === 'wear') {
    $('wear').innerHTML = data.list.map(([m, v]) => `<tr><td>${m} MPa</td><td>${(v * 100).toFixed(2)}%</td><td>${STONES[m]}</td></tr>`).join('');
    return;
  }
  const b = LINKED_BENCHMARKS[data.id];
  plots[data.id] = data.plot;
  $(`test-${data.id}`).querySelector('.verdict').textContent = `${data.error < b.limit ? '合格' : '不合格'}　誤差 ${(data.error * 100).toFixed(1)}%`;
  plot(data.id);
};
addEventListener('resize', () => { Object.keys(plots).forEach(plot); if (latest) { profile(); section(); } });

legend();
restart();
checker.postMessage({ type: 'check' });
