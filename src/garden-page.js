// garden.html の画面。計算は garden-worker.js に任せる。

import { Relief } from './relief.js';
import { calendar, rate, span, YEAR } from './simtime.js';

const $ = (id) => document.getElementById(id);
const worker = new Worker(new URL('./garden-worker.js', import.meta.url), { type: 'module' });
const mix = (a, b, t) => { const k = Math.min(1, Math.max(0, t)); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; };
const number = (v, digits = 0) => v.toLocaleString('ja-JP', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const css = (c) => `rgb(${c.map(Math.round)})`;
const SAND = [210, 182, 136], MUD = [138, 112, 84], GRAVEL = [168, 160, 146], STONE = [118, 120, 124], WATER = [62, 146, 196], SPRING = [240, 96, 72], CUT = [214, 84, 64], FILL = [70, 132, 214], SAME = [232, 226, 210];
const SPEEDS = [['watch', '本物の速さ'], ['x1', '15分で1年'], ['x10', '×10'], ['x100', '×100'], ['max', '一気に1年の終わりまで']];
const RATES = [[0.00002, '少し（0.02 L/秒）'], [0.00005, 'ふつう（0.05 L/秒）'], [0.0002, '多い（0.2 L/秒）']];

let latest = null, springs = [], playing = false, speed = 'x1', over = false, record = null;

const relief = new Relief($('land'), (x, y) => {
  if (over) return;
  const near = springs.findIndex((s) => Math.hypot(s.x - x, s.y - y) < 2.5);
  if (near >= 0) return;
  if (springs.length >= 3) { $('probe').textContent = '水源は3つまでです。消してから置き直してください。'; return; }
  springs.push({ x, y, rate: 0.00005 });
  sendSprings();
});
relief.angle = { turn: 0.25, tilt: 0.75, zoom: 0.95 };
if (!relief.gl) $('probe').textContent = 'この端末では立体を表示できません（WebGL2 が必要です）。';
$('near').onclick = () => relief.zoom(0.85);
$('far').onclick = () => relief.zoom(1 / 0.85);

function sendSprings() {
  worker.postMessage({ type: 'springs', springs });
  drawSprings();
}

function drawSprings() {
  const list = $('springs');
  list.replaceChildren();
  if (!springs.length) { const li = document.createElement('li'); li.textContent = 'まだありません。地面を押すと置けます。'; li.style.color = 'var(--soft)'; list.append(li); }
  springs.forEach((s, k) => {
    const li = document.createElement('li'), seg = document.createElement('div');
    li.append(`${k + 1}. 左から${number((s.x + 0.5) * 0.1, 1)} m・奥から${number((s.y + 0.5) * 0.1, 1)} m`);
    seg.className = 'seg';
    for (const [value, label] of RATES) {
      const b = document.createElement('button');
      b.textContent = label; b.setAttribute('aria-pressed', String(s.rate === value)); b.disabled = over;
      b.onclick = () => { s.rate = value; sendSprings(); };
      seg.append(b);
    }
    const del = document.createElement('button');
    del.textContent = '消す'; del.disabled = over;
    del.onclick = () => { springs.splice(k, 1); sendSprings(); };
    seg.append(del);
    li.append(seg);
    list.append(li);
  });
}

function drawSpeeds() {
  const seg = $('speeds');
  seg.replaceChildren();
  for (const [id, label] of SPEEDS) {
    const b = document.createElement('button');
    b.textContent = label; b.setAttribute('aria-pressed', String(speed === id));
    b.onclick = () => { speed = id; worker.postMessage({ type: 'speed', speed }); drawSpeeds(); };
    seg.append(b);
  }
}

function color(d, i) {
  if (d.depth[i] > 0.002) return mix(WATER.map((c) => c * 1.15), WATER.map((c) => c * 0.6), d.depth[i] / 0.1);
  if (d.bare[i]) return STONE;
  const m = d.soil[i * 3], g = d.soil[i * 3 + 2];
  return mix(mix(SAND, MUD, m / 0.4), GRAVEL, g / 0.6);
}

function paint() {
  if (!latest) return;
  const d = latest, height = d.ground.map((z, i) => z + (d.depth[i] > 0.002 ? d.depth[i] : 0));
  const marks = new Set(springs.map((s) => s.y * d.nx + s.x));
  relief.show({ nx: d.nx, ny: d.ny, dx: d.dx, height }, (i) => (marks.has(i) ? SPRING : color(d, i)), { tall: 2, low: -0.1, middle: 0.35 });
}

function facts(d) {
  const raining = d.rain * 3.6e6;
  const rows = [
    ['天気', raining > 0.05 ? `雨（1時間に${number(raining, 1)} mm）` : '雨なし'],
    ['地形の早回し', `${number(d.morph)}倍`],
    ['降った雨', `${number(d.water.rain, 2)} m³`],
    ['水源から出た水', `${number(d.water.spring, 1)} m³`],
    ['庭から流れ出た水', `${number(d.water.out, 1)} m³`],
  ];
  $('facts').replaceChildren(...rows.map(([k, v]) => { const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; div.append(dt, dd); return div; }));
}

function legend() {
  $('legend').replaceChildren(...[[SAND, '砂'], [MUD, '泥が多い'], [GRAVEL, '砂利が多い'], [STONE, '石'], [WATER, '水'], [SPRING, '水源']].map(([c, t]) => {
    const span = document.createElement('span'), i = document.createElement('i');
    i.className = 'swatch'; i.style.background = css(c); span.append(i, t); return span;
  }));
}

worker.onmessage = ({ data }) => {
  if (data.type === 'frame') {
    latest = data;
    const c = calendar(Math.min(data.time, YEAR - 1));
    $('date').textContent = data.over ? '1シム年が終わりました' : c.label;
    $('left').textContent = data.over ? '' : `1年の終わりまで ${span(YEAR - data.time)}`;
    $('bar').firstChild.style.width = `${(100 * data.time) / YEAR}%`;
    $('pace').textContent = data.playing ? `実際の速さ: ${data.pace > 0 ? rate(data.pace) : '測っています'}` : '止まっています';
    facts(data);
    if (!record) paint();
    requestAnimationFrame(() => worker.postMessage({ type: 'drawn' }));
  } else if (data.type === 'end') {
    over = true; playing = false; $('play').textContent = '始める'; $('play').disabled = true;
    drawSprings();
    showEnd(data);
  }
};

function showEnd(d) {
  record = d;
  const s = d.summary;
  $('verdict').textContent = `1年で${number(s.cut * 1000)} Lの土が掘られ、${number(s.fill * 1000)} Lが庭の中に積もり、${number(s.lost * 1000)} Lが手前の縁から出ていきました。いちばん深く掘れた所は${number(-s.deepest * 100, 1)} cm、いちばん厚く積もった所は${number(s.highest * 100, 1)} cmです。この1年に降った雨は${number(s.rainfall * 1000)} mmでした。`;
  const canvas = $('diff'), last = d.history[d.history.length - 1].ground;
  canvas.width = d.nx; canvas.height = d.ny;
  const ctx = canvas.getContext('2d'), img = ctx.createImageData(d.nx, d.ny);
  for (let i = 0; i < d.nx * d.ny; i++) {
    const v = last[i] - d.start[i], c = v < 0 ? mix(SAME, CUT, -v / 0.1) : mix(SAME, FILL, v / 0.1);
    img.data.set([...c.map(Math.round), 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  $('scale').style.background = `linear-gradient(90deg, ${css(CUT)}, ${css(SAME)}, ${css(FILL)})`;
  $('scale').style.padding = '14px 4px 0';
  const slider = $('replay');
  slider.max = String(d.history.length - 1); slider.value = slider.max;
  const show = () => {
    const h = d.history[+slider.value];
    $('replayDate').textContent = h.time >= YEAR - 1 ? '1年の終わり' : calendar(h.time).label;
    relief.show({ nx: d.nx, ny: d.ny, dx: d.dx, height: h.ground }, (i) => {
      const v = h.ground[i] - d.start[i];
      return v < -0.003 ? mix(SAND, CUT, -v / 0.1) : v > 0.003 ? mix(SAND, FILL, v / 0.1) : SAND;
    }, { tall: 2, low: -0.1, middle: 0.35 });
  };
  slider.oninput = show;
  show();
  $('end').classList.add('open');
}

$('play').onclick = () => {
  if (over) return;
  playing = !playing;
  $('play').textContent = playing ? '止める' : '続ける';
  worker.postMessage({ type: 'play', playing });
};
$('again').onclick = () => {
  over = false; record = null; playing = false; springs = [];
  $('play').textContent = '始める'; $('play').disabled = false; $('end').classList.remove('open');
  worker.postMessage({ type: 'start' });
  drawSprings();
};

legend(); drawSpeeds(); drawSprings();
worker.postMessage({ type: 'start' });
