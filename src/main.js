import { Camera, attachControls } from './camera.js';
import { Collection } from './collection.js';
import { Engine } from './engine.js';
import { LANDFORMS } from './landforms.js';
import { POWER_MAX, Power } from './power.js';
import { Renderer } from './renderer.js';
import { YEARS_PER_STEP } from './sim.js';
import { METERS_PER_CELL, PRESETS } from './terrain.js';

const $ = (id) => document.getElementById(id);
const FLOWS = [['細流', 0.08], ['小川', 0.2], ['川', 0.45], ['大河', 1.0]];
const SPEEDS = [['ゆっくり', 60], ['はやい', 240], ['最速', 5000]];
const MAX_SOURCES = 5;

// メニュー（menu.js）の枠の中で開かれたときの親。直接開いたときは null
let shell = null;
try { if (window.parent !== window && window.parent.takeSnapshot) shell = window.parent; } catch { /* 別サイトの枠の中 */ }

function boot(saved = {}) {
  const canvas = $('view');
  let renderer;
  try {
    renderer = new Renderer(canvas);
  } catch (error) {
    console.error(error);
    $('hint').textContent = 'このブラウザでは3D表示（WebGL2）を使えません。新しいChromeかSafariでお試しください。';
    return;
  }
  const camera = Object.assign(new Camera(), saved.camera);
  let storage = null;
  try { storage = window.localStorage; } catch { /* 保存できない環境 */ }
  const collection = new Collection(storage);
  const power = new Power(saved.limited, saved.power);
  const state = {
    preset: PRESETS[saved.preset] ? saved.preset : 'alternating',
    sources: saved.sources || [],
    speed: saved.speed ?? 1,
    playing: false,
    selected: -1,
  };
  let frame = null, n = 256, redraw = true, seeking = false, watching = false, flight = null;

  // 計算は Worker で行い、使えない環境では同じものを画面側で動かす
  let post;
  function runHere() {
    const engine = new Engine((m) => receive(m));
    const clock = () => performance.now();
    post = (m) => engine.handle(m);
    setInterval(() => engine.tick(clock(), clock), 16);
    start();
  }
  try {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    let ready = false;
    worker.onmessage = (e) => {
      if (e.data.type === 'ready') { ready = true; post = (m, t) => worker.postMessage(m, t || []); start(); } else receive(e.data);
    };
    worker.onerror = (e) => { console.error(e.message); if (!ready) { worker.terminate(); runHere(); } };
  } catch {
    runHere();
  }

  function start() {
    post({ type: 'rate', rate: SPEEDS[state.speed][1] });
    load(state.preset, state.sources);
  }

  function load(preset, sources) {
    state.preset = preset;
    state.sources = sources;
    state.selected = -1;
    frame = null;
    power.steps = 0;
    post({ type: 'init', preset, sources });
    post({ type: 'rate', rate: SPEEDS[state.speed][1] });
    setPlaying(sources.length > 0);
    $('mountain').textContent = PRESETS[preset].name;
    updateSources();
  }

  function receive(m) {
    if (m.type === 'terrain') {
      n = m.n;
      renderer.setTerrain(m);
      renderer.setTrees(m.trees);
    } else if (m.type === 'found') {
      discover(m);
    } else if (m.type === 'frame') {
      if (frame) post({ type: 'buffers', a: frame.a, b: frame.b }, [frame.a.buffer, frame.b.buffer]);
      frame = m;
      renderer.setFrame(m.a, m.b);
      power.advance(m.steps);
      if (power.limited) showPower();
      const man = (m.steps * YEARS_PER_STEP) / 10000;
      $('years').textContent = man < 100 ? man.toFixed(1) : Math.round(man).toLocaleString('ja-JP');
      $('depth').textContent = Math.round(m.deepest * METERS_PER_CELL).toLocaleString('ja-JP');
      $('time').max = Math.max(1, m.count - 1);
      $('time').disabled = m.count < 2;
      if (!seeking) $('time').value = m.count < 2 ? 1 : m.index;
      redraw = true;
    }
  }

  function setPlaying(playing) {
    state.playing = playing;
    post({ type: 'play', playing });
    $('play').setAttribute('aria-label', playing ? '一時停止' : '時間を進める');
    $('play').classList.toggle('on', playing);
  }

  // ---- 水源 ----
  function updateSources() {
    post({ type: 'sources', sources: state.sources });
    $('pins').replaceChildren(...state.sources.map((s, i) => {
      const b = document.createElement('button');
      b.className = 'pin';
      b.setAttribute('aria-label', `水源${i + 1}：${FLOWS.find((f) => f[1] === s.rate)?.[0] ?? ''}`);
      b.onclick = () => select(state.selected === i ? -1 : i);
      return b;
    }));
    select(state.selected);
  }

  function select(i) {
    state.selected = i;
    const s = state.sources[i];
    [...$('pins').children].forEach((p, k) => p.classList.toggle('on', k === i));
    $('source').hidden = !s;
    if (s) for (const b of $('flows').children) b.setAttribute('aria-pressed', String(+b.value === s.rate));
    showPower();
    $('hint').hidden = state.sources.length > 0;
    redraw = true;
  }

  function showPower() {
    $('power').hidden = !power.limited;
    if (power.limited) {
      const v = Math.floor(power.value);
      $('powerBar').style.width = `${(v / POWER_MAX) * 100}%`;
      $('powerValue').textContent = v;
    }
    const s = state.sources[state.selected];
    for (const b of $('flows').children) {
      const cost = s ? power.cost(+b.value, s.rate) : 0;
      b.disabled = Boolean(s) && !power.canPay(+b.value, s.rate);
      b.querySelector('small').textContent = power.limited && cost > 0 ? `力 ${cost}` : '';
    }
  }

  function heightAt(x, y) {
    const i = (Math.round(y) * n + Math.round(x)) * 4;
    return frame.a[i] + frame.a[i + 1];
  }

  function pick(px, py) {
    const r = canvas.getBoundingClientRect();
    const d = camera.ray((px - r.left) / r.width, (py - r.top) / r.height), e = camera.eye;
    for (let t = 0; t < camera.dist + 400; t += 0.5) {
      const x = e[0] + d[0] * t + n / 2, y = e[2] + d[2] * t + n / 2, z = e[1] + d[1] * t;
      if (x < 0 || y < 0 || x > n - 1 || y > n - 1 || y - n / 2 > renderer.cut) continue;
      if (z <= heightAt(x, y)) return z < heightAt(x, y) - 3 ? null : [x, y]; // 側面に当たったら無視
    }
    return null;
  }

  attachControls(canvas, camera, {
    onChange: () => { flight = null; redraw = true; },
    onTap: (px, py) => {
      if (watching) { watch(false); return; }
      if (!$('picker').hidden || !$('book').hidden) { openPanel(null); return; }
      if (state.selected >= 0) { select(-1); return; }
      if (!frame) return;
      const hit = pick(px, py);
      if (!hit) return;
      if (state.sources.length >= MAX_SOURCES) { toast(`水源は${MAX_SOURCES}つまでです`); return; }
      // 力が足りなければ、いま払える中でいちばん多い水量で置く
      const rate = [0.45, 0.2, 0.08].find((r) => power.canPay(r));
      if (!rate) { toast('水の力が足りません。時間を進めると回復します'); return; }
      power.pay(rate);
      const inside = (v) => Math.min(n - 5, Math.max(4, Math.round(v)));
      state.sources.push({ x: inside(hit[0]), y: inside(hit[1]), rate });
      state.selected = state.sources.length - 1;
      updateSources();
      if (!state.playing) setPlaying(true);
    },
  });

  let toastTimer;
  function toast(text) {
    $('toast').textContent = text;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2500);
  }

  // ---- 操作部 ----
  const option = (label, value, onclick) => {
    const b = document.createElement('button');
    b.append(label);
    b.value = value;
    b.onclick = onclick;
    return b;
  };
  $('flows').append(...FLOWS.map(([label, rate]) => {
    const b = option(label, rate, () => {
      const s = state.sources[state.selected];
      if (!power.pay(rate, s.rate)) return;
      s.rate = rate;
      updateSources();
    });
    b.append(document.createElement('small'));
    return b;
  }));
  $('remove').onclick = () => {
    state.sources.splice(state.selected, 1);
    state.selected = -1;
    updateSources();
  };
  $('speeds').append(...SPEEDS.map(([label], i) => option(label, i, () => {
    state.speed = i;
    post({ type: 'rate', rate: SPEEDS[i][1] });
    showSpeed();
  })));
  const showSpeed = () => [...$('speeds').children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === state.speed)));
  showSpeed();
  $('play').onclick = () => setPlaying(!state.playing);
  $('time').oninput = () => {
    seeking = true;
    if (state.playing) setPlaying(false);
    post({ type: 'seek', index: +$('time').value });
  };
  $('time').onchange = () => { seeking = false; };
  $('restart').onclick = () => load(state.preset, []);

  $('presets').append(...Object.entries(PRESETS).map(([id, p]) => {
    const b = option('', id, () => { openPanel(null); load(id, []); });
    const name = document.createElement('b'), note = document.createElement('span');
    name.textContent = p.name;
    note.textContent = p.note;
    b.append(name, note);
    return b;
  }));
  function openPanel(id) {
    for (const panel of ['picker', 'book']) $(panel).hidden = panel !== id || !$(panel).hidden;
    if (!$('book').hidden) showBook();
  }
  $('mountain').onclick = () => openPanel('picker');
  $('bookOpen').onclick = () => openPanel('book');
  $('closePicker').onclick = $('closeBook').onclick = () => openPanel(null);

  $('limits').append(...[['なし', false], ['あり', true]].map(([label, on]) => option(label, on, () => {
    power.limited = on;
    power.value = POWER_MAX;
    showLimits();
    showPower();
  })));
  const showLimits = () => [...$('limits').children].forEach((b) => b.setAttribute('aria-pressed', String((b.value === 'true') === power.limited)));
  showLimits();

  // ---- 図鑑 ----
  const text = (tag, content, className = '') => {
    const e = document.createElement(tag);
    e.textContent = content;
    e.className = className;
    return e;
  };
  const years = (steps) => {
    const v = (steps * YEARS_PER_STEP) / 10000;
    return `約${v < 100 ? v.toFixed(1) : Math.round(v)}万年`;
  };
  const known = Object.entries(LANDFORMS).filter(([, l]) => !l.soon);

  function showCount() {
    $('bookCount').textContent = `${known.filter(([id]) => collection.has(id)).length}/${known.length}`;
  }

  function showBook() {
    $('entries').replaceChildren(...Object.entries(LANDFORMS).map(([id, l]) => {
      const li = document.createElement('li'), records = Object.entries(collection.entries[id] ?? {}).filter(([p]) => PRESETS[p]);
      li.append(text('b', records.length || l.soon ? l.name : '？？？'));
      if (l.soon) li.append(text('span', 'これから追加する地形です'));
      else if (!records.length) li.append(text('span', 'まだ見つかっていません'));
      else {
        li.className = 'got';
        li.append(text('p', l.text));
        for (const [preset, r] of records) li.append(text('span', `${PRESETS[preset].name}　${years(r.steps)}で発見、そのとき${l.measure} ${r.size} ${l.unit}`));
      }
      return li;
    }));
  }

  let foundTimer;
  const queue = [];
  function discover(m) {
    const news = collection.add(state.preset, m);
    if (!news) return;
    showCount();
    if (!$('book').hidden) showBook();
    queue.push({ ...m, news, preset: state.preset });
    if ($('found').hidden) showFound();
  }

  function showFound() {
    clearTimeout(foundTimer);
    const m = queue.shift();
    $('found').hidden = !m;
    if (!m) return;
    const l = LANDFORMS[m.id];
    $('foundTitle').textContent = m.news === 'new' ? `図鑑に「${l.name}」が加わりました` : `この山でも「${l.name}」ができました`;
    $('foundNote').textContent = `${l.measure} ${m.size} ${l.unit}・${years(m.steps)}`;
    $('foundGo').onclick = () => {
      if (m.preset === state.preset && frame) {
        flight = { from: [...camera.target], zoom: camera.zoom, to: [m.x - n / 2, heightAt(m.x, m.y), m.y - n / 2], start: performance.now() };
        redraw = true;
      }
      showFound();
    };
    foundTimer = setTimeout(showFound, 7000);
  }
  showCount();

  // ---- 眺める ----
  function watch(on) {
    watching = on;
    document.body.classList.toggle('watching', on);
    shell?.setImmersive(on);
    if (on) { select(-1); openPanel(null); toast('画面をタップすると戻ります'); }
    redraw = true;
  }
  $('watch').onclick = () => watch(true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (watching) watch(false); else openPanel(null); } });

  const toggle = (id, apply) => {
    $(id).onclick = () => {
      const on = $(id).getAttribute('aria-pressed') !== 'true';
      $(id).setAttribute('aria-pressed', String(on));
      apply(on);
      redraw = true;
    };
  };
  const setCut = (on) => { renderer.cut = on ? +$('cut').value - n / 2 : 1e3; redraw = true; };
  toggle('section', (on) => {
    $('cutRow').hidden = !on;
    // 最初は、選んでいる（なければ最後に置いた）水源を通る面で切る
    const s = state.sources[state.selected] ?? state.sources.at(-1);
    if (on && s) $('cut').value = s.y;
    setCut(on);
  });
  $('cut').oninput = () => setCut(true);
  toggle('depthMode', (on) => { renderer.mode = on ? 1 : 0; $('legend').hidden = !on; });

  // ---- 描画 ----
  new ResizeObserver(() => { redraw = true; }).observe(canvas);
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let before = 0;
  requestAnimationFrame(function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(100, now - before);
    before = now;
    if (watching && !still.matches) camera.yaw += dt * 0.00005;
    if (flight) {
      const k = still.matches ? 1 : Math.min(1, Math.max(0, (now - flight.start) / 1200)), e = k * k * (3 - 2 * k);
      camera.target = flight.from.map((v, i) => v + (flight.to[i] - v) * e);
      camera.zoom = flight.zoom + (Math.max(3.2, flight.zoom) - flight.zoom) * e;
      if (k === 1) flight = null;
      redraw = true;
    }
    if (!redraw && !state.playing && !watching) return;
    redraw = false;
    camera.update(canvas.clientWidth / Math.max(1, canvas.clientHeight));
    renderer.draw(camera, (now / 1000) % 1000);
    if (!frame) return;
    [...$('pins').children].forEach((el, i) => {
      const s = state.sources[i];
      const p = camera.project([s.x - n / 2, heightAt(s.x, s.y), s.y - n / 2]);
      el.hidden = !p || s.y - n / 2 > renderer.cut;
      if (p) el.style.transform = `translate(${p[0] * canvas.clientWidth}px, ${p[1] * canvas.clientHeight}px)`;
    });
  });

  window.snapshot = () => ({
    preset: state.preset, sources: state.sources, speed: state.speed, limited: power.limited, power: power.value,
    camera: { yaw: camera.yaw, pitch: camera.pitch, zoom: camera.zoom, target: camera.target },
  });
}

boot(shell?.takeSnapshot?.() ?? {});
