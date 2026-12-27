// 入口のメニュー。各場面は独立したページで、枠（iframe）の中に開く。
// 枠を外せばその場面の計算も描画も止まるので、場面どうしは互いに影響しない。

import { DEV, TOP, VERSION, resolve } from './scenes.js';
import { startScenery } from './scenery.js';

const $ = (id) => document.getElementById(id);
const GAME = 'Water Flow Simulator';
let stopScenery = null, opened = null, handover = null;

function item({ name, note, href, className = '' }) {
  const li = document.createElement('li'), box = document.createElement(href ? 'a' : 'div');
  if (href) box.href = href;
  box.className = className;
  for (const [tag, text] of [['b', name], ['span', note]]) {
    if (text) box.appendChild(document.createElement(tag)).textContent = text;
  }
  li.append(box);
  return li;
}
const sceneItem = (s) => item(s.page ? { ...s, href: `#${s.id}` } : { name: s.name, note: '準備中', className: 'soon' });

function showMenu(dev) {
  $('title').textContent = dev ? '開発用モード' : GAME;
  $('lead').textContent = dev ? 'シミュレーションの仕組みを、段階ごとに確かめる場所です。' : '水が山を削り、谷や崖をつくる。';
  $('version').textContent = `バージョン ${VERSION}`;
  $('items').replaceChildren(...(dev
    ? [...DEV.map(sceneItem), item({ name: 'メニューに戻る', href: '#menu', className: 'back' })]
    : [...TOP.map(sceneItem), item({ name: '開発用モード', note: '水などの計算を、実験室で確かめる', href: '#dev' })]));
  $('menu').scrollTop = 0;
  stopScenery ??= startScenery($('scenery'));
}

function showScene({ scene, parent }) {
  stopScenery?.();
  stopScenery = null;
  const dev = parent === 'dev', frame = document.createElement('iframe');
  $('back').href = dev ? '#dev' : '#menu';
  $('back').textContent = dev ? '開発用モード' : 'メニュー';
  $('here').textContent = scene.name;
  frame.title = scene.name;
  frame.src = scene.page;
  $('stage').replaceChildren(frame);
  frame.focus();
}

function route(first) {
  const to = resolve(location.hash), id = to.scene?.id ?? to.view;
  if (id === opened) return;
  opened = id;
  const inScene = to.view === 'scene';
  $('bar').hidden = !inScene;
  $('menu').hidden = inScene;
  document.title = inScene ? to.scene.name : to.view === 'dev' ? '開発用モード' : GAME;
  if (inScene) { showScene(to); return; }
  $('stage').replaceChildren();
  showMenu(to.view === 'dev');
  if (first !== true) $('title').focus();
}

// 場面のページとの取り決め（どれも任意）
// - 場面は window.snapshot() で今の状態を返せる。ページの更新時に、次の版の同じ場面へ引き継ぐ
// - 場面は parent.takeSnapshot() で、引き継がれた状態を一度だけ受け取れる
// - 場面は parent.setImmersive(true) で、上の帯を隠せる
window.takeSnapshot = () => {
  const data = handover?.id === opened ? handover.data : null;
  handover = null;
  return data;
};
window.setImmersive = (on) => { $('bar').hidden = on; };

function boot(saved) {
  handover = saved?.id ? saved : null;
  if (handover && !location.hash) history.replaceState(null, '', `#${handover.id}`);
  addEventListener('hashchange', route);
  route(true);
  window.claude?.hot?.snapshot?.(() => {
    let data = null;
    try { data = $('stage').firstChild?.contentWindow.snapshot?.() ?? null; } catch { /* 読み込み途中 */ }
    return { id: opened, data };
  });
}
if (window.claude?.hot?.ready) window.claude.hot.ready((data) => boot(data));
else boot(window.claude?.hot?.data);
