import { Engine } from './engine.js';

const engine = new Engine((message, transfer) => self.postMessage(message, transfer || []));
self.onmessage = (e) => engine.handle(e.data);
const clock = () => performance.now();
(function loop() {
  engine.tick(clock(), clock);
  setTimeout(loop, engine.playing ? 0 : 16);
})();
self.postMessage({ type: 'ready' });
