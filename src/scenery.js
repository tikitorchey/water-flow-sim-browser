// メニューの背景。ジオラマと同じ計算と描画で、川が山を削っていく様子を流す。

import { Camera } from './camera.js';
import { Renderer } from './renderer.js';

const SOURCES = [{ x: 128, y: 112, rate: 0.45 }, { x: 150, y: 128, rate: 0.2 }];

/** 背景を始める。戻り値を呼ぶと、計算も描画も止めて片付ける */
export function startScenery(box) {
  const canvas = document.createElement('canvas');
  box.replaceChildren(canvas);
  let renderer, worker;
  try {
    renderer = new Renderer(canvas);
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  } catch (error) {
    // 背景は飾りなので、描けない環境では空の色だけにする
    console.warn(error);
    box.replaceChildren();
    return () => {};
  }
  const camera = new Camera(), still = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = null, before = 0, request = 0;
  const play = () => worker.postMessage({ type: 'play', playing: !document.hidden });
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'ready') {
      worker.postMessage({ type: 'init', preset: 'alternating', sources: SOURCES });
      worker.postMessage({ type: 'rate', rate: 60 });
      play();
    } else if (m.type === 'terrain') {
      renderer.setTerrain(m);
      renderer.setTrees(m.trees);
    } else if (m.type === 'frame') {
      if (frame) worker.postMessage({ type: 'buffers', a: frame.a, b: frame.b }, [frame.a.buffer, frame.b.buffer]);
      frame = m;
      renderer.setFrame(m.a, m.b);
    }
  };
  document.addEventListener('visibilitychange', play);
  request = requestAnimationFrame(function loop(now) {
    request = requestAnimationFrame(loop);
    if (!still.matches) camera.yaw += Math.min(100, now - before) * 0.00004;
    before = now;
    camera.update(canvas.clientWidth / Math.max(1, canvas.clientHeight));
    renderer.draw(camera, still.matches ? 0 : (now / 1000) % 1000);
  });

  return () => {
    cancelAnimationFrame(request);
    document.removeEventListener('visibilitychange', play);
    worker.terminate();
    renderer.gl.getExtension('WEBGL_lose_context')?.loseContext();
    box.replaceChildren();
  };
}
