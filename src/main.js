import { Camera, attachControls } from './camera.js';
import { Engine } from './engine.js';
import { Renderer } from './renderer.js';
import { YEARS_PER_STEP } from './sim.js';
import { METERS_PER_CELL, PRESETS } from './terrain.js';

const $ = (id) => document.getElementById(id);
const FLOWS = [['細流', 0.08], ['小川', 0.2], ['川', 0.45], ['大河', 1.0]];
const SPEEDS = [['ゆっくり', 60], ['はやい', 240], ['最速', 5000]];
const MAX_SOURCES = 5;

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
  const state = {
    preset: PRESETS[saved.preset] ? saved.preset : 'alternating',
    sources: saved.sources || [],
    speed: saved.speed ?? 1,
    playing: false,
    selected: -1,
  };
  let frame = null, n = 256, redraw = true, seeking = false;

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
    } else if (m.type === 'frame') {
      if (frame) post({ type: 'buffers', a: frame.a, b: frame.b }, [frame.a.buffer, frame.b.buffer]);
      frame = m;
      renderer.setFrame(m.a, m.b);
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
    $('hint').hidden = state.sources.length > 0;
    redraw = true;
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
    onChange: () => { redraw = true; },
    onTap: (px, py) => {
      if (!$('picker').hidden) { $('picker').hidden = true; return; }
      if (state.selected >= 0) { select(-1); return; }
      if (!frame) return;
      const hit = pick(px, py);
      if (!hit) return;
      if (state.sources.length >= MAX_SOURCES) { toast(`水源は${MAX_SOURCES}つまでです`); return; }
      const inside = (v) => Math.min(n - 5, Math.max(4, Math.round(v)));
      state.sources.push({ x: inside(hit[0]), y: inside(hit[1]), rate: 0.45 });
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
    b.textContent = label;
    b.value = value;
    b.onclick = onclick;
    return b;
  };
  $('flows').append(...FLOWS.map(([label, rate]) => option(label, rate, () => {
    state.sources[state.selected].rate = rate;
    updateSources();
  })));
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
    const b = option('', id, () => { $('picker').hidden = true; load(id, []); });
    const name = document.createElement('b'), note = document.createElement('span');
    name.textContent = p.name;
    note.textContent = p.note;
    b.append(name, note);
    return b;
  }));
  $('mountain').onclick = () => { $('picker').hidden = !$('picker').hidden; };
  $('closePicker').onclick = () => { $('picker').hidden = true; };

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
  requestAnimationFrame(function loop(now) {
    requestAnimationFrame(loop);
    if (!redraw && !state.playing) return;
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

  window.claude?.hot?.snapshot?.(() => ({
    preset: state.preset, sources: state.sources, speed: state.speed,
    camera: { yaw: camera.yaw, pitch: camera.pitch, zoom: camera.zoom, target: camera.target },
  }));
}

if (window.claude?.hot?.ready) window.claude.hot.ready((data) => boot(data || {}));
else boot(window.claude?.hot?.data ?? {});
